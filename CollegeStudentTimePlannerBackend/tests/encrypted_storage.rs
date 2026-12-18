use sqlx::{
    MySqlPool,
    mysql::{MySqlConnectOptions, MySqlPoolOptions},
};
use std::collections::HashMap;
use time_planner_backend::storage::{EncryptedStore, StorageError, VaultTransit, migrate_keys};
use uuid::Uuid;

async fn pool(host: &str, port: u16, database: &str, user: &str, password: &str) -> MySqlPool {
    MySqlPoolOptions::new()
        .max_connections(3)
        .connect_with(
            MySqlConnectOptions::new()
                .host(host)
                .port(port)
                .database(database)
                .username(user)
                .password(password),
        )
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "Requires local .env, initialized persistent Vault, and both MySQL containers"]
async fn real_storage_roundtrip_isolation_tampering_and_reconnect() {
    let values: HashMap<String, String> = dotenvy::from_path_iter(".env")
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let setting =
        |name: &str, default: &str| values.get(name).cloned().unwrap_or_else(|| default.into());
    let data_host = setting("DOCKER_MYSQL_HOST", "mysql");
    let data_port = setting("DOCKER_MYSQL_PORT", "3306").parse().unwrap();
    let key_host = setting("DOCKER_KEY_MYSQL_HOST", "key-mysql");
    let key_port = setting("DOCKER_KEY_MYSQL_PORT", "3306").parse().unwrap();
    let vault_address = setting("VAULT_ADDR", "http://vault:8200");
    let data = pool(
        &data_host,
        data_port,
        &values["MYSQL_DATABASE"],
        &values["MYSQL_USER"],
        &values["MYSQL_PASSWORD"],
    )
    .await;
    let keys = pool(
        &key_host,
        key_port,
        &setting("KEY_MYSQL_DATABASE", "planner_keys"),
        &setting("KEY_MYSQL_USER", "planner_keys"),
        &values["KEY_MYSQL_PASSWORD"],
    )
    .await;
    sqlx::migrate!().run(&data).await.unwrap();
    migrate_keys(&keys).await.unwrap();
    let token =
        zeroize::Zeroizing::new(std::fs::read_to_string("/run/secrets/vault_app_token").unwrap());
    let vault = VaultTransit::new(vault_address.clone(), &token).unwrap();
    let store = EncryptedStore::new(data.clone(), keys.clone(), vault.clone());
    let mode = std::env::var("STORAGE_RECOVERY_MODE").unwrap_or_default();
    if mode == "verify" {
        let fixture: serde_json::Value =
            serde_json::from_slice(&std::fs::read("/test-state/fixture.json").unwrap()).unwrap();
        let owner = Uuid::parse_str(fixture["owner"].as_str().unwrap()).unwrap();
        let record = Uuid::parse_str(fixture["record"].as_str().unwrap()).unwrap();
        assert_eq!(
            &*store.load(owner, record).await.unwrap(),
            b"private sleep and todo data"
        );
        cleanup(&data, &keys, owner).await;
        std::fs::remove_file("/test-state/fixture.json").unwrap();
        return;
    }
    // The application token must not read key configuration / export the master key.
    let denied = reqwest::Client::new()
        .get(format!(
            "{}/v1/transit/keys/data-keys",
            vault_address.trim_end_matches('/')
        ))
        .header("X-Vault-Token", token.trim())
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), reqwest::StatusCode::FORBIDDEN);
    let owner = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users (id,wechat_app_id,wechat_open_id) VALUES (?, 'storage-test', ?)",
    )
    .bind(owner.to_string())
    .bind(Uuid::new_v4().to_string())
    .execute(&data)
    .await
    .unwrap();
    let secret = b"private sleep and todo data";
    let record = store.save(owner, secret).await.unwrap();
    assert_eq!(&*store.load(owner, record).await.unwrap(), secret);
    assert!(matches!(
        store.load(Uuid::new_v4(), record).await,
        Err(StorageError::NotFound)
    ));
    let cipher: Vec<u8> = sqlx::query_scalar("SELECT ciphertext FROM encrypted_records WHERE id=?")
        .bind(record.to_string())
        .fetch_one(&data)
        .await
        .unwrap();
    assert!(!cipher.windows(secret.len()).any(|v| v == secret));
    let mut corrupted = cipher.clone();
    corrupted[0] ^= 1;
    sqlx::query("UPDATE encrypted_records SET ciphertext=? WHERE id=?")
        .bind(corrupted)
        .bind(record.to_string())
        .execute(&data)
        .await
        .unwrap();
    assert!(matches!(
        store.load(owner, record).await,
        Err(StorageError::InvalidData)
    ));
    sqlx::query("UPDATE encrypted_records SET ciphertext=? WHERE id=?")
        .bind(cipher)
        .bind(record.to_string())
        .execute(&data)
        .await
        .unwrap();
    drop(store);
    let reconnected = pool(
        &data_host,
        data_port,
        &values["MYSQL_DATABASE"],
        &values["MYSQL_USER"],
        &values["MYSQL_PASSWORD"],
    )
    .await;
    let store = EncryptedStore::new(reconnected, keys.clone(), vault);
    assert_eq!(&*store.load(owner, record).await.unwrap(), secret);
    let unavailable = EncryptedStore::new(
        data.clone(),
        keys.clone(),
        VaultTransit::new(vault_address, "invalid-token").unwrap(),
    );
    assert!(matches!(
        unavailable.load(owner, record).await,
        Err(StorageError::KeyService)
    ));
    if mode == "seed" {
        std::fs::write(
            "/test-state/fixture.json",
            serde_json::to_vec(
                &serde_json::json!({"owner":owner.to_string(),"record":record.to_string()}),
            )
            .unwrap(),
        )
        .unwrap();
        return;
    }
    cleanup(&data, &keys, owner).await;
}

async fn cleanup(data: &MySqlPool, keys: &MySqlPool, owner: Uuid) {
    // Only remove the randomly generated fixture; ordinary reads never delete source records.
    sqlx::query("DELETE FROM encrypted_records WHERE user_id=?")
        .bind(owner.to_string())
        .execute(data)
        .await
        .unwrap();
    sqlx::query("DELETE FROM wrapped_data_keys WHERE user_id=?")
        .bind(owner.to_string())
        .execute(keys)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users WHERE id=?")
        .bind(owner.to_string())
        .execute(data)
        .await
        .unwrap();
}
