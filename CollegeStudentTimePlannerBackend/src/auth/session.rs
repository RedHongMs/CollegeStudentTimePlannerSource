use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(super) const TTL: u64 = 3600;
const ISSUER: &str = "time-planner-backend";

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Claims {
    pub sub: String,
    pub jti: String,
    exp: u64,
    iat: u64,
    iss: String,
    aud: String,
}

#[derive(Debug)]
pub(super) enum SessionError {
    Invalid,
    Unavailable,
}

// Never derive Debug: this contains signing material.
pub(super) struct Sessions {
    pool: MySqlPool,
    encoding: EncodingKey,
    decoding: DecodingKey,
    validation: Validation,
    audience: String,
}
impl Sessions {
    pub fn new(pool: MySqlPool, secret: &str, app_id: &str) -> Result<Arc<Self>, SessionError> {
        if secret.len() != 64 || !secret.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(SessionError::Unavailable);
        }
        let audience = format!("time-planner-miniprogram:{app_id}");
        let mut validation = Validation::new(Algorithm::HS256);
        validation.set_issuer(&[ISSUER]);
        validation.set_audience(&[&audience]);
        validation.set_required_spec_claims(&["exp", "iat", "iss", "aud", "sub"]);
        validation.leeway = 0;
        Ok(Arc::new(Self {
            pool,
            encoding: EncodingKey::from_secret(secret.as_bytes())
                .map_err(|_| SessionError::Unavailable)?,
            decoding: DecodingKey::from_secret(secret.as_bytes())
                .map_err(|_| SessionError::Unavailable)?,
            validation,
            audience,
        }))
    }

    pub async fn issue(&self, user_id: &str) -> Result<String, SessionError> {
        let now = now()?;
        let claims = Claims {
            sub: user_id.to_owned(),
            jti: Uuid::new_v4().to_string(),
            exp: now + TTL,
            iat: now,
            iss: ISSUER.into(),
            aud: self.audience.clone(),
        };
        let token = encode(&Header::new(Algorithm::HS256), &claims, &self.encoding)
            .map_err(|_| SessionError::Unavailable)?;
        sqlx::query("DELETE FROM auth_sessions WHERE expires_at <= UNIX_TIMESTAMP()")
            .execute(&self.pool)
            .await
            .map_err(|_| SessionError::Unavailable)?;
        sqlx::query("INSERT INTO auth_sessions (id,user_id,expires_at) VALUES (?,?,?)")
            .bind(&claims.jti)
            .bind(&claims.sub)
            .bind(claims.exp)
            .execute(&self.pool)
            .await
            .map_err(|_| SessionError::Unavailable)?;
        Ok(token)
    }

    fn decode(&self, token: &str) -> Result<Claims, SessionError> {
        if token.len() > 4096 {
            return Err(SessionError::Invalid);
        }
        let claims = decode::<Claims>(token, &self.decoding, &self.validation)
            .map_err(|_| SessionError::Invalid)?
            .claims;
        let now = now()?;
        if claims.iat > now
            || claims.exp <= now
            || claims.exp.checked_sub(claims.iat) != Some(TTL)
            || Uuid::parse_str(&claims.sub).is_err()
            || Uuid::parse_str(&claims.jti).is_err()
        {
            return Err(SessionError::Invalid);
        }
        Ok(claims)
    }

    pub async fn authenticate(&self, token: &str) -> Result<Claims, SessionError> {
        let claims = self.decode(token)?;
        let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM auth_sessions WHERE id=? AND user_id=? AND expires_at=? AND expires_at>UNIX_TIMESTAMP()")
            .bind(&claims.jti).bind(&claims.sub).bind(claims.exp)
            .fetch_one(&self.pool).await.map_err(|_| SessionError::Unavailable)?;
        if exists != 1 {
            return Err(SessionError::Invalid);
        }
        Ok(claims)
    }

    pub async fn revoke(&self, claims: &Claims) -> Result<(), SessionError> {
        sqlx::query("DELETE FROM auth_sessions WHERE id=? AND user_id=?")
            .bind(&claims.jti)
            .bind(&claims.sub)
            .execute(&self.pool)
            .await
            .map_err(|_| SessionError::Unavailable)?;
        Ok(())
    }
}
fn now() -> Result<u64, SessionError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_secs())
        .map_err(|_| SessionError::Unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn jwt_rejects_bad_signature_expiry_audience_issuer_algorithm_and_future_issue() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://unused:unused@127.0.0.1/unused")
            .unwrap();
        let sessions = Sessions::new(pool, &"a".repeat(64), "test-app").unwrap();
        let now = now().unwrap();
        let base = Claims {
            sub: Uuid::new_v4().to_string(),
            jti: Uuid::new_v4().to_string(),
            iat: now,
            exp: now + TTL,
            iss: ISSUER.into(),
            aud: sessions.audience.clone(),
        };
        let token = encode(&Header::new(Algorithm::HS256), &base, &sessions.encoding).unwrap();
        assert!(sessions.decode(&token).is_ok());
        assert!(sessions.decode("bad").is_err());
        let wrong = EncodingKey::from_secret(&[b'b'; 64]).unwrap();
        assert!(
            sessions
                .decode(&encode(&Header::new(Algorithm::HS256), &base, &wrong).unwrap())
                .is_err()
        );
        assert!(
            sessions
                .decode(&encode(&Header::new(Algorithm::HS512), &base, &sessions.encoding).unwrap())
                .is_err()
        );
        for kind in 0..5 {
            let mut claims = base.clone();
            match kind {
                0 => {
                    claims.iat = now - 7200;
                    claims.exp = now - 3600;
                }
                1 => claims.aud = "other".into(),
                2 => claims.iss = "other".into(),
                3 => {
                    claims.iat = now + 3600;
                    claims.exp = claims.iat + TTL;
                }
                _ => claims.sub = "not-a-user".into(),
            }
            let token =
                encode(&Header::new(Algorithm::HS256), &claims, &sessions.encoding).unwrap();
            assert!(sessions.decode(&token).is_err());
        }
    }
}
