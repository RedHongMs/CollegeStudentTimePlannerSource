//! Internal storage foundation. No HTTP handler exposes these methods until session authorization exists.
use std::{fmt, time::Duration};

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{AeadInPlace, OsRng, rand_core::RngCore},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::header::{HeaderMap, HeaderValue};
use serde_json::json;
use sqlx::{MySqlPool, Row};
use uuid::Uuid;
use zeroize::Zeroizing;

const MAX_PAYLOAD: usize = 1024 * 1024;
const FORMAT: u16 = 1;

#[derive(Debug)]
pub enum StorageError {
    Database,
    KeyService,
    InvalidData,
    NotFound,
}
impl fmt::Display for StorageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Encrypted storage operation failed: {self:?}")
    }
}
impl std::error::Error for StorageError {}
impl From<sqlx::Error> for StorageError {
    fn from(_: sqlx::Error) -> Self {
        Self::Database
    }
}

#[derive(Clone)]
pub struct VaultTransit {
    client: reqwest::Client,
    address: String,
}

impl VaultTransit {
    pub fn new(address: String, token: &str) -> Result<Self, StorageError> {
        let mut headers = HeaderMap::new();
        let mut token =
            HeaderValue::from_str(token.trim()).map_err(|_| StorageError::KeyService)?;
        token.set_sensitive(true);
        headers.insert("X-Vault-Token", token);
        let client = reqwest::Client::builder()
            .default_headers(headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| StorageError::KeyService)?;
        Ok(Self {
            client,
            address: address.trim_end_matches('/').to_owned(),
        })
    }

    async fn post(
        &self,
        operation: &str,
        body: &impl serde::Serialize,
    ) -> Result<serde_json::Value, StorageError> {
        self.client
            .post(format!("{}/v1/{operation}", self.address))
            .json(body)
            .send()
            .await
            .map_err(|_| StorageError::KeyService)?
            .error_for_status()
            .map_err(|_| StorageError::KeyService)?
            .json()
            .await
            .map_err(|_| StorageError::KeyService)
    }

    pub async fn renew_token(&self) -> Result<(), StorageError> {
        self.post("auth/token/renew-self", &json!({}))
            .await
            .map(|_| ())
    }

    async fn wrap(&self, key: &[u8], context: &str) -> Result<String, StorageError> {
        #[derive(serde::Serialize)]
        struct Wrap<'a> {
            plaintext: &'a str,
            context: String,
        }
        let encoded = Zeroizing::new(STANDARD.encode(key));
        let response = self
            .post(
                "transit/encrypt/data-keys",
                &Wrap {
                    plaintext: &encoded,
                    context: STANDARD.encode(context),
                },
            )
            .await?;
        response["data"]["ciphertext"]
            .as_str()
            .filter(|v| v.starts_with("vault:v"))
            .map(str::to_owned)
            .ok_or(StorageError::KeyService)
    }

    async fn unwrap(
        &self,
        wrapped: &str,
        context: &str,
    ) -> Result<Zeroizing<Vec<u8>>, StorageError> {
        // Vault's JSON deserializer needs an owned string; explicitly clear its plaintext field.
        let mut response = self
            .post(
                "transit/decrypt/data-keys",
                &json!({
                    "ciphertext": wrapped, "context": STANDARD.encode(context),
                }),
            )
            .await?;
        let encoded = match response["data"]["plaintext"].take() {
            serde_json::Value::String(value) => Zeroizing::new(value),
            _ => return Err(StorageError::KeyService),
        };
        let decoded = Zeroizing::new(
            STANDARD
                .decode(encoded.as_bytes())
                .map_err(|_| StorageError::KeyService)?,
        );
        if decoded.len() != 32 {
            return Err(StorageError::KeyService);
        }
        Ok(decoded)
    }
}

pub async fn migrate_keys(pool: &MySqlPool) -> Result<(), sqlx::migrate::MigrateError> {
    sqlx::migrate!("./key-migrations").run(pool).await
}

pub struct EncryptedStore {
    data: MySqlPool,
    keys: MySqlPool,
    vault: VaultTransit,
}
impl EncryptedStore {
    pub fn new(data: MySqlPool, keys: MySqlPool, vault: VaultTransit) -> Self {
        Self { data, keys, vault }
    }

    /// Call only after server-side session authorization and upload consent.
    /// One fresh key per immutable record avoids shared-key nonce reuse.
    pub async fn save(&self, owner: Uuid, plaintext: &[u8]) -> Result<Uuid, StorageError> {
        if plaintext.len() > MAX_PAYLOAD {
            return Err(StorageError::InvalidData);
        }
        let record = Uuid::new_v4();
        let key_id = Uuid::new_v4();
        let context = context(owner, key_id);
        let key = new_key();
        let (nonce, ciphertext) = encrypt(&key[..], &aad(owner, record, key_id), plaintext)?;
        let wrapped = self.vault.wrap(&key[..], &context).await?;
        // Store the recovery material first. Never delete it after an ambiguous data commit.
        // A failed data write may leave an orphan key; reconciliation must check ownership before cleanup.
        sqlx::query("INSERT INTO wrapped_data_keys (id,user_id,wrapped_key) VALUES (?,?,?)")
            .bind(key_id.to_string())
            .bind(owner.to_string())
            .bind(wrapped)
            .execute(&self.keys)
            .await?;
        sqlx::query("INSERT INTO encrypted_records (id,user_id,key_id,format_version,nonce,ciphertext) VALUES (?,?,?,?,?,?)")
            .bind(record.to_string()).bind(owner.to_string()).bind(key_id.to_string()).bind(FORMAT)
            .bind(nonce.to_vec()).bind(ciphertext).execute(&self.data).await?;
        Ok(record)
    }

    /// Returned plaintext is zeroized on drop; callers must not log or persist copies.
    /// Reading never deletes the source record or its recovery key.
    pub async fn load(
        &self,
        owner: Uuid,
        record: Uuid,
    ) -> Result<Zeroizing<Vec<u8>>, StorageError> {
        let row = sqlx::query("SELECT CAST(key_id AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_ai_ci AS key_id,format_version,nonce,ciphertext FROM encrypted_records WHERE id=? AND user_id=?")
            .bind(record.to_string()).bind(owner.to_string()).fetch_optional(&self.data).await?
            .ok_or(StorageError::NotFound)?;
        let key_id: String = row.try_get("key_id")?;
        let key_id = Uuid::parse_str(&key_id).map_err(|_| StorageError::InvalidData)?;
        let version: u16 = row.try_get("format_version")?;
        let nonce: Vec<u8> = row.try_get("nonce")?;
        let ciphertext: Vec<u8> = row.try_get("ciphertext")?;
        if version != FORMAT || ciphertext.len() > MAX_PAYLOAD + 16 {
            return Err(StorageError::InvalidData);
        }
        let wrapped: Option<String> = sqlx::query_scalar(
            "SELECT CAST(wrapped_key AS CHAR CHARACTER SET utf8mb4) COLLATE utf8mb4_0900_ai_ci FROM wrapped_data_keys WHERE id=? AND user_id=?",
        ).bind(key_id.to_string()).bind(owner.to_string()).fetch_optional(&self.keys).await?;
        let key = self
            .vault
            .unwrap(
                &wrapped.ok_or(StorageError::KeyService)?,
                &context(owner, key_id),
            )
            .await?;
        decrypt(&key, &nonce, &aad(owner, record, key_id), &ciphertext)
    }
}

fn context(owner: Uuid, key: Uuid) -> String {
    format!("time-planner:key:v1:{owner}:{key}")
}
fn aad(owner: Uuid, record: Uuid, key: Uuid) -> Vec<u8> {
    format!("time-planner:record:v1:{owner}:{record}:{key}").into_bytes()
}
fn new_key() -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *key);
    key
}
fn encrypt(key: &[u8], aad: &[u8], plaintext: &[u8]) -> Result<([u8; 12], Vec<u8>), StorageError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| StorageError::InvalidData)?;
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let mut data = Zeroizing::new(plaintext.to_vec());
    cipher
        .encrypt_in_place(Nonce::from_slice(&nonce), aad, &mut *data)
        .map_err(|_| StorageError::InvalidData)?;
    Ok((nonce, data.to_vec())) // This copy is ciphertext, not plaintext.
}
fn decrypt(
    key: &[u8],
    nonce: &[u8],
    aad: &[u8],
    ciphertext: &[u8],
) -> Result<Zeroizing<Vec<u8>>, StorageError> {
    if nonce.len() != 12 {
        return Err(StorageError::InvalidData);
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| StorageError::InvalidData)?;
    let mut data = Zeroizing::new(ciphertext.to_vec());
    cipher
        .decrypt_in_place(Nonce::from_slice(nonce), aad, &mut *data)
        .map_err(|_| StorageError::InvalidData)?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ciphertext_rejects_tampering_owner_record_and_key_changes() {
        let key = new_key();
        let owner = Uuid::new_v4();
        let record = Uuid::new_v4();
        let key_id = Uuid::new_v4();
        let binding = aad(owner, record, key_id);
        let (nonce, mut data) = encrypt(&key[..], &binding, b"private routine").unwrap();
        assert_eq!(
            decrypt(&key[..], &nonce, &binding, &data)
                .unwrap()
                .as_slice(),
            b"private routine"
        );
        for changed in [
            aad(Uuid::new_v4(), record, key_id),
            aad(owner, Uuid::new_v4(), key_id),
            aad(owner, record, Uuid::new_v4()),
        ] {
            assert!(decrypt(&key[..], &nonce, &changed, &data).is_err());
        }
        assert!(decrypt(&new_key()[..], &nonce, &binding, &data).is_err());
        assert!(decrypt(&key[..], &nonce[..11], &binding, &data).is_err());
        data[0] ^= 1;
        assert!(decrypt(&key[..], &nonce, &binding, &data).is_err());
    }
}
