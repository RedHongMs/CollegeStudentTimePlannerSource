use super::{ApiError, AppState, identity};
use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    schema_version: u8,
    theme: String,
    background: Background,
    brightness: u8,
    transparency: u8,
    blur: u8,
    #[serde(default)]
    ui_transparency: u8,
    #[serde(default = "default_ui_blur")]
    ui_blur: u8,
}

fn default_ui_blur() -> u8 {
    18
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Background {
    Theme,
    Image,
}

#[derive(Serialize)]
struct Saved {
    settings: Option<Settings>,
}

impl Settings {
    pub(super) fn validate(&self) -> Result<(), ApiError> {
        if self.schema_version != 1
            || ![
                "default", "sage", "sand", "mist", "charcoal", "midnight", "forest",
            ]
            .contains(&self.theme.as_str())
            || self.brightness > 100
            || self.transparency > 100
            || self.blur > 30
            || self.ui_transparency > 100
            || self.ui_blur > 30
        {
            return Err(invalid());
        }
        Ok(())
    }
    pub(super) fn uses_image(&self) -> bool {
        self.background == Background::Image
    }
}

pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/appearance", get(read).put(save).delete(remove))
}

fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_APPEARANCE",
        "请提交有效的主题和背景参数",
    )
}

fn unavailable<T>(_: T) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "APPEARANCE_UNAVAILABLE",
        "云端外观设置暂时不可用",
    )
}

async fn owner(state: &AppState, headers: &HeaderMap) -> Result<String, ApiError> {
    // The cloud deployment exposes only Caddy, which overwrites this header.
    if headers
        .get("x-forwarded-proto")
        .is_some_and(|value| value == "http")
    {
        return Err(ApiError::new(
            StatusCode::UPGRADE_REQUIRED,
            "APPEARANCE_HTTPS_REQUIRED",
            "云端外观设置请使用 HTTPS",
        ));
    }
    Ok(identity(state, headers).await?.sub)
}

async fn read(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Saved>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let stored: Option<String> = sqlx::query_scalar("SELECT CAST(settings AS CHAR CHARACTER SET utf8mb4) FROM user_appearance WHERE user_id = ?")
        .bind(owner).fetch_optional(&state.pool).await.map_err(unavailable)?;
    let settings = stored
        .map(|json| serde_json::from_str::<Settings>(&json))
        .transpose()
        .map_err(unavailable)?;
    if let Some(value) = &settings {
        value.validate().map_err(unavailable)?;
    }
    Ok(Json(Saved { settings }))
}

async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Settings>, JsonRejection>,
) -> Result<Json<Saved>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let Json(settings) = body.map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "APPEARANCE_TOO_LARGE",
                "外观设置请求过大",
            )
        } else {
            invalid()
        }
    })?;
    settings.validate()?;
    let json = serde_json::to_string(&settings).map_err(unavailable)?;
    sqlx::query("INSERT INTO user_appearance (user_id, settings) VALUES (?, ?) ON DUPLICATE KEY UPDATE settings = VALUES(settings)")
        .bind(owner).bind(json).execute(&state.pool).await.map_err(unavailable)?;
    Ok(Json(Saved {
        settings: Some(settings),
    }))
}

async fn remove(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let owner = owner(&state, &headers).await?;
    sqlx::query("DELETE FROM user_appearance WHERE user_id = ?")
        .bind(owner)
        .execute(&state.pool)
        .await
        .map_err(unavailable)?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use serde_json::json;
    use tower::ServiceExt;

    async fn call(
        app: &Router,
        method: &str,
        token: Option<&str>,
        protocol: &str,
        body: serde_json::Value,
    ) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder()
            .method(method)
            .uri("/api/appearance")
            .header("content-type", "application/json")
            .header("x-forwarded-proto", protocol);
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        assert_eq!(response.headers()["cache-control"], "no-store");
        let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
        )
    }

    #[tokio::test]
    async fn all_methods_require_authentication_and_https() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://unused:unused@localhost/unused")
            .unwrap();
        let state = AppState::new(pool, "test-app".into(), "unused".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let app = super::super::router(state);
        for method in ["GET", "PUT", "DELETE"] {
            assert_eq!(
                call(&app, method, None, "https", json!({})).await.0,
                StatusCode::UNAUTHORIZED
            );
            assert_eq!(
                call(&app, method, None, "http", json!({})).await.0,
                StatusCode::UPGRADE_REQUIRED
            );
        }
    }

    #[tokio::test]
    #[ignore = "Requires isolated MySQL in TEST_APPEARANCE_MYSQL_URL"]
    async fn persists_replaces_isolates_and_deletes_settings() {
        let pool = sqlx::MySqlPool::connect(&std::env::var("TEST_APPEARANCE_MYSQL_URL").unwrap())
            .await
            .unwrap();
        sqlx::migrate!().run(&pool).await.unwrap();
        let app_id = format!("appearance-test-{}", uuid::Uuid::new_v4());
        let state = AppState::new(pool.clone(), app_id.clone(), "unused".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let sessions = state.sessions.as_ref().unwrap().clone();
        let first = super::super::find_or_create_user(&pool, &app_id, "first")
            .await
            .unwrap();
        let second = super::super::find_or_create_user(&pool, &app_id, "second")
            .await
            .unwrap();
        let token = sessions.issue(&first).await.unwrap();
        let other = sessions.issue(&second).await.unwrap();
        let app = super::super::router(state);
        assert_eq!(
            call(&app, "GET", Some(&token), "https", json!(null))
                .await
                .1,
            json!({"settings":null})
        );
        let mut settings = json!({"schemaVersion":1,"theme":"midnight","background":"image","brightness":50,"transparency":20,"blur":30,"uiTransparency":37,"uiBlur":12});
        for theme in ["midnight", "forest"] {
            settings["theme"] = json!(theme);
            let saved = call(&app, "PUT", Some(&token), "https", settings.clone()).await;
            assert_eq!(saved.0, StatusCode::OK);
            assert_eq!(saved.1, json!({"settings":settings.clone()}));
            assert_eq!(
                call(&app, "GET", Some(&token), "https", json!(null))
                    .await
                    .1,
                saved.1
            );
        }
        assert_eq!(
            call(&app, "GET", Some(&other), "https", json!(null))
                .await
                .1,
            json!({"settings":null})
        );
        let mut invalid = settings.clone();
        invalid["blur"] = json!(31);
        assert_eq!(
            call(&app, "PUT", Some(&token), "https", invalid).await.0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            call(&app, "GET", Some(&token), "https", json!(null))
                .await
                .1,
            json!({"settings":settings})
        );
        assert_eq!(
            call(&app, "DELETE", Some(&other), "https", json!(null))
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        assert!(
            !call(&app, "GET", Some(&token), "https", json!(null))
                .await
                .1["settings"]
                .is_null()
        );
        for _ in 0..2 {
            assert_eq!(
                call(&app, "DELETE", Some(&token), "https", json!(null))
                    .await
                    .0,
                StatusCode::NO_CONTENT
            );
        }
        assert!(
            call(&app, "GET", Some(&token), "https", json!(null))
                .await
                .1["settings"]
                .is_null()
        );
        sqlx::query("DELETE FROM users WHERE wechat_app_id = ?")
            .bind(app_id)
            .execute(&pool)
            .await
            .unwrap();
    }
    #[test]
    fn rejects_unknown_fields_versions_and_out_of_range_values() {
        let valid = json!({"schemaVersion":1,"theme":"midnight","background":"image","brightness":50,"transparency":0,"blur":30});
        assert_eq!(
            serde_json::from_value::<Settings>(valid.clone())
                .unwrap()
                .ui_blur,
            18
        );
        assert_eq!(
            serde_json::from_value::<Settings>(valid.clone())
                .unwrap()
                .ui_transparency,
            0
        );
        let mut current = valid.clone();
        current["uiTransparency"] = json!(100);
        assert!(
            serde_json::from_value::<Settings>(current)
                .unwrap()
                .validate()
                .is_ok()
        );
        assert!(
            serde_json::from_value::<Settings>(valid.clone())
                .unwrap()
                .validate()
                .is_ok()
        );
        for (field, value) in [
            ("schemaVersion", json!(2)),
            ("theme", json!("unknown")),
            ("blur", json!(31)),
            ("brightness", json!(101)),
            ("transparency", json!(101)),
            ("uiTransparency", json!(101)),
            ("uiBlur", json!(31)),
            ("imagePath", json!("local-file")),
        ] {
            let mut bad = valid.clone();
            bad[field] = value;
            assert!(match serde_json::from_value::<Settings>(bad) {
                Ok(settings) => settings.validate().is_err(),
                Err(_) => true,
            });
        }
    }
}
