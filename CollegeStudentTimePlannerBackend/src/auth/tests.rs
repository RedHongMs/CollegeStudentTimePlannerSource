use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions};
use tower::ServiceExt;

use super::*;

fn test_state() -> AppState {
    let pool = MySqlPoolOptions::new()
        .connect_lazy("mysql://unused:unused@127.0.0.1/unused")
        .unwrap();
    AppState::new(pool, "test-app".into(), "test-secret".into())
        .unwrap()
        .with_session_secret(&"a".repeat(64))
        .unwrap()
}

#[tokio::test]
async fn bearer_is_required_and_cannot_be_replaced_by_client_user_id() {
    for (method, path) in [
        ("GET", "/api/auth/me?userId=someone-else"),
        ("POST", "/api/auth/logout"),
    ] {
        for values in [
            vec![],
            vec!["Bearer invalid"],
            vec!["Basic invalid"],
            vec!["Bearer  invalid"],
            vec!["Bearer invalid", "Bearer other"],
        ] {
            let mut request = Request::builder().method(method).uri(path);
            for value in values {
                request = request.header(header::AUTHORIZATION, value);
            }
            let response = router(test_state())
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(response.headers()[header::WWW_AUTHENTICATE], "Bearer");
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap())
                    .unwrap();
            assert_eq!(body["error"]["code"], "AUTH_REQUIRED");
        }
    }
}

#[tokio::test]
async fn data_endpoint_is_reserved_and_never_returns_client_selected_user_data() {
    for path in ["/api/data/record", "/api/data/record?userId=someone-else"] {
        let response = router(test_state())
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_IMPLEMENTED);
        let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["error"]["code"], "DATA_API_NOT_ENABLED");
        assert!(body.get("data").is_none());
    }
}

async fn call_login(state: AppState, body: &str) -> (StatusCode, Value) {
    let response = router(state)
        .oneshot(
            Request::post("/api/auth/wechat/login")
                .header("content-type", "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 8192).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

async fn mock_wechat(body: Value) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let mock = Router::new().route("/", get(move || async move { Json(body) }));
    let task = tokio::spawn(async move {
        axum::serve(listener, mock).await.unwrap();
    });
    (format!("http://{address}/"), task)
}

#[tokio::test]
async fn malformed_codes_are_rejected_without_database_or_wechat_calls() {
    for body in [
        "{}",
        "{",
        r#"{"code":""}"#,
        r#"{"code":"  "}"#,
        r#"{"code":12}"#,
    ] {
        let (status, body) = call_login(test_state(), body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"]["code"], "INVALID_REQUEST");
    }
    let (status, _) = call_login(test_state(), &json!({"code": "x".repeat(513)}).to_string()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn missing_secret_is_reported_without_issuing_a_fake_user_id() {
    let mut state = test_state();
    state.app_secret.clear();
    let (status, body) = call_login(state, r#"{"code":"temporary-code"}"#).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["error"]["code"], "WECHAT_NOT_CONFIGURED");
    assert!(body.get("userId").is_none());
}

#[tokio::test]
async fn upstream_failures_are_sanitized_and_do_not_issue_user_ids() {
    for (upstream, expected_status, expected_code) in [
        (
            json!({"errcode": 40029, "errmsg": "contains-secret"}),
            StatusCode::UNAUTHORIZED,
            "INVALID_WECHAT_CODE",
        ),
        (
            json!({"errcode": 40163}),
            StatusCode::UNAUTHORIZED,
            "INVALID_WECHAT_CODE",
        ),
        (
            json!({"errcode": 40125}),
            StatusCode::SERVICE_UNAVAILABLE,
            "WECHAT_NOT_CONFIGURED",
        ),
        (
            json!({"errcode": -1}),
            StatusCode::BAD_GATEWAY,
            "WECHAT_UNAVAILABLE",
        ),
        (
            json!({"session_key": "private-session-key"}),
            StatusCode::BAD_GATEWAY,
            "WECHAT_UNAVAILABLE",
        ),
    ] {
        let (endpoint, mock_task) = mock_wechat(upstream).await;
        let mut state = test_state();
        state.wechat_endpoint = endpoint;
        let (status, body) = call_login(state, r#"{"code":"temporary-code"}"#).await;
        mock_task.abort();
        assert_eq!(status, expected_status);
        assert_eq!(body["error"]["code"], expected_code);
        assert!(body.get("userId").is_none());
        assert!(!body.to_string().contains("contains-secret"));
        assert!(!body.to_string().contains("private-session-key"));
    }
}

#[tokio::test]
#[ignore = "Requires local MySQL configured in the backend .env; creates and removes test identities"]
async fn database_identity_is_stable_concurrent_and_scoped_to_the_app() {
    let values: std::collections::HashMap<String, String> = dotenvy::from_path_iter(".env")
        .expect("Provide the local backend .env")
        .collect::<Result<_, _>>()
        .unwrap();
    let test_host = std::env::var("TEST_MYSQL_HOST").unwrap_or_else(|_| {
        values
            .get("MYSQL_HOST")
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".into())
    });
    let options = MySqlConnectOptions::new()
        .host(&test_host)
        .port(
            values
                .get("MYSQL_PORT")
                .map(String::as_str)
                .unwrap_or("3306")
                .parse()
                .unwrap(),
        )
        .database(&values["MYSQL_DATABASE"])
        .username(&values["MYSQL_USER"])
        .password(&values["MYSQL_PASSWORD"]);
    let pool = MySqlPoolOptions::new()
        .max_connections(5)
        .connect_with(options.clone())
        .await
        .unwrap();
    sqlx::migrate!().run(&pool).await.unwrap();
    let app_id = format!("test-{}", Uuid::new_v4());
    let other_app_id = format!("test-{}", Uuid::new_v4());
    let (first, concurrent) = tokio::join!(
        find_or_create_user(&pool, &app_id, "OpenIdCase"),
        find_or_create_user(&pool, &app_id, "OpenIdCase"),
    );
    let user_id = first.unwrap();
    assert_eq!(user_id, concurrent.unwrap());
    assert!(Uuid::parse_str(&user_id).is_ok());
    assert_ne!(
        user_id,
        find_or_create_user(&pool, &app_id, "openidcase")
            .await
            .unwrap()
    );
    assert_ne!(
        user_id,
        find_or_create_user(&pool, &other_app_id, "OpenIdCase")
            .await
            .unwrap()
    );

    // Reconnect and exercise the full HTTP endpoint with a fake WeChat response.
    pool.close().await;
    let pool = MySqlPoolOptions::new().connect_with(options).await.unwrap();
    let (endpoint, mock_task) = mock_wechat(json!({
        "openid": "OpenIdCase", "session_key": "must-not-leave-the-server"
    }))
    .await;
    let mut state = AppState::new(pool.clone(), app_id.clone(), "test-secret".into())
        .unwrap()
        .with_session_secret(&"a".repeat(64))
        .unwrap();
    state.wechat_endpoint = endpoint;
    let (status, body) = call_login(state.clone(), r#"{"code":"temporary-code"}"#).await;
    let (second_status, second) =
        call_login(state.clone(), r#"{"code":"another-mock-code"}"#).await;
    mock_task.abort();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["userId"], user_id);
    assert_eq!(body["tokenType"], "Bearer");
    assert_eq!(body["expiresIn"], 3600);
    let token = body["accessToken"].as_str().unwrap();
    assert!(!token.is_empty());
    assert_eq!(second_status, StatusCode::OK);
    let second_token = second["accessToken"].as_str().unwrap();
    assert_ne!(token, second_token);
    let app = router(state);
    for (method, path, credential, expected) in [
        (
            "GET",
            "/api/auth/me?userId=someone-else",
            token,
            StatusCode::OK,
        ),
        ("POST", "/api/auth/logout", token, StatusCode::NO_CONTENT),
        ("GET", "/api/auth/me", token, StatusCode::UNAUTHORIZED),
        ("GET", "/api/auth/me", second_token, StatusCode::OK),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header(header::AUTHORIZATION, format!("Bearer {credential}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        if expected == StatusCode::OK {
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap())
                    .unwrap();
            assert_eq!(body, json!({"userId":user_id}));
        }
    }
    sqlx::query("DELETE FROM users WHERE wechat_app_id IN (?, ?)")
        .bind(app_id)
        .bind(other_app_id)
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
}
