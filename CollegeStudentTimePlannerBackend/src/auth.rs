use std::sync::Arc;
use std::time::Duration;

mod appearance;
mod cloud_storage;
mod export;
mod privacy;
mod profile;
mod routine_analysis;
mod routine_sync;
mod session;

use axum::http::{HeaderMap, header};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;
use uuid::Uuid;

pub(crate) const WECHAT_ENDPOINT: &str = "https://api.weixin.qq.com/sns/jscode2session";

#[derive(Clone)]
pub(crate) struct AppState {
    pool: MySqlPool,
    client: reqwest::Client,
    app_id: String,
    app_secret: String,
    wechat_endpoint: String,
    sessions: Option<Arc<session::Sessions>>,
    routine_analysis: Option<Arc<routine_analysis::Provider>>,
    cloud_store: Option<Arc<time_planner_backend::storage::EncryptedStore>>,
}

impl AppState {
    pub(crate) fn new(
        pool: MySqlPool,
        app_id: String,
        app_secret: String,
    ) -> Result<Self, reqwest::Error> {
        Ok(Self {
            pool,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            app_id,
            app_secret,
            wechat_endpoint: WECHAT_ENDPOINT.into(),
            sessions: None,
            routine_analysis: None,
            cloud_store: None,
        })
    }

    pub(crate) fn with_session_secret(mut self, secret: &str) -> Result<Self, std::io::Error> {
        self.sessions = Some(
            session::Sessions::new(self.pool.clone(), secret, &self.app_id).map_err(|_| {
                std::io::Error::other(
                    "AUTH_SIGNING_KEY must be an independent random 64-character hex secret",
                )
            })?,
        );
        Ok(self)
    }

    pub(crate) fn with_wechat_endpoint(mut self, endpoint: &str) -> Result<Self, std::io::Error> {
        // This upstream receives AppSecret. Require HTTPS and forbid credentials or extra query data.
        let invalid = || {
            std::io::Error::other(
                "WECHAT_SESSION_URL must be an HTTPS URL without credentials, query or fragment",
            )
        };
        let url = reqwest::Url::parse(endpoint).map_err(|_| invalid())?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || endpoint.chars().any(char::is_whitespace)
        {
            return Err(invalid());
        }
        self.wechat_endpoint = url.to_string();
        Ok(self)
    }

    pub(crate) fn with_routine_analysis(mut self) -> Result<Self, std::io::Error> {
        self.routine_analysis = routine_analysis::Provider::from_env()?.map(Arc::new);
        Ok(self)
    }

    pub(crate) fn with_cloud_store(
        mut self,
        store: Option<time_planner_backend::storage::EncryptedStore>,
    ) -> Self {
        self.cloud_store = store.map(Arc::new);
        self
    }
}

pub(crate) fn router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(|| async { Json(Health { status: "ok" }) }))
        .route("/api/auth/wechat/login", post(login))
        .route("/api/auth/me", get(me))
        .route("/api/auth/logout", post(logout))
        .route("/api/data/{record_id}", get(reserved_data))
        .route("/api/privacy/notices", get(privacy::notices))
        .merge(routine_sync::routes())
        .merge(appearance::routes())
        .merge(profile::routes())
        .merge(cloud_storage::routes())
        .merge(routine_analysis::routes())
        .route(
            "/api/events/export",
            post(export::download).layer(DefaultBodyLimit::max(export::MAX_BODY_BYTES)),
        )
        .layer(DefaultBodyLimit::max(4096))
        .layer(axum::middleware::map_response(no_store))
        .with_state(state)
}

async fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

async fn identity(state: &AppState, headers: &HeaderMap) -> Result<session::Claims, ApiError> {
    let sessions = state
        .sessions
        .as_ref()
        .ok_or_else(ApiError::auth_unavailable)?;
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let value = values.next().ok_or_else(ApiError::auth_required)?;
    if values.next().is_some() {
        return Err(ApiError::auth_required());
    }
    let value = value.to_str().map_err(|_| ApiError::auth_required())?;
    let (scheme, token) = value.split_once(' ').ok_or_else(ApiError::auth_required)?;
    if !scheme.eq_ignore_ascii_case("Bearer")
        || token.is_empty()
        || token.chars().any(char::is_whitespace)
    {
        return Err(ApiError::auth_required());
    }
    sessions
        .authenticate(token)
        .await
        .map_err(ApiError::session_error)
}

async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let claims = identity(&state, &headers).await?;
    Ok(Json(serde_json::json!({"userId":claims.sub})))
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let claims = identity(&state, &headers).await?;
    state
        .sessions
        .as_ref()
        .ok_or_else(ApiError::auth_unavailable)?
        .revoke(&claims)
        .await
        .map_err(ApiError::session_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reserved_data() -> ApiError {
    ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "DATA_API_NOT_ENABLED",
        "数据接口尚未开放，请先完成会话鉴权与同步授权",
    )
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
}

#[derive(Deserialize)]
struct LoginRequest {
    code: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoginResponse {
    user_id: String,
    access_token: String,
    token_type: &'static str,
    expires_in: u64,
}

#[derive(Deserialize)]
struct WechatResponse {
    openid: Option<String>,
    errcode: Option<i64>,
    // session_key, unionid and errmsg are deliberately not retained or returned.
}

async fn login(
    State(state): State<AppState>,
    payload: Result<Json<LoginRequest>, JsonRejection>,
) -> Result<Json<LoginResponse>, ApiError> {
    let Json(payload) = payload.map_err(|_| ApiError::invalid_request())?;
    if payload.code.is_empty()
        || payload.code.len() > 512
        || payload.code.chars().any(char::is_whitespace)
    {
        return Err(ApiError::invalid_request());
    }
    if state.app_id.trim().is_empty() || state.app_secret.trim().is_empty() {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "WECHAT_NOT_CONFIGURED",
            "微信登录尚未配置，请联系开发者",
        ));
    }
    let sessions = state
        .sessions
        .as_ref()
        .ok_or_else(ApiError::auth_unavailable)?;
    let response = state
        .client
        .get(&state.wechat_endpoint)
        .query(&[
            ("appid", state.app_id.as_str()),
            ("secret", state.app_secret.as_str()),
            ("js_code", payload.code.as_str()),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|_| ApiError::wechat_unavailable())?;
    if !response.status().is_success() {
        return Err(ApiError::wechat_unavailable());
    }
    let wechat: WechatResponse = response
        .json()
        .await
        .map_err(|_| ApiError::wechat_unavailable())?;
    match wechat.errcode.unwrap_or(0) {
        0 => {}
        40029 | 40163 => {
            return Err(ApiError::new(
                StatusCode::UNAUTHORIZED,
                "INVALID_WECHAT_CODE",
                "微信登录凭证已失效，请重试",
            ));
        }
        40013 | 40125 => {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "WECHAT_NOT_CONFIGURED",
                "微信登录配置有误，请联系开发者",
            ));
        }
        _ => return Err(ApiError::wechat_unavailable()),
    }
    let open_id = wechat
        .openid
        .filter(|id| !id.is_empty() && id.len() <= 128 && id.is_ascii())
        .ok_or_else(ApiError::wechat_unavailable)?;
    let user_id = find_or_create_user(&state.pool, &state.app_id, &open_id)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "DATABASE_UNAVAILABLE",
                "暂时无法获取用户标识，请稍后重试",
            )
        })?;
    let access_token = sessions
        .issue(&user_id)
        .await
        .map_err(ApiError::session_error)?;
    Ok(Json(LoginResponse {
        user_id,
        access_token,
        token_type: "Bearer",
        expires_in: session::TTL,
    }))
}

async fn find_or_create_user(
    pool: &MySqlPool,
    app_id: &str,
    open_id: &str,
) -> Result<String, sqlx::Error> {
    // The unique key makes simultaneous first logins converge on the stored UUID.
    sqlx::query(
        "INSERT INTO users (id, wechat_app_id, wechat_open_id) VALUES (?, ?, ?) \
         ON DUPLICATE KEY UPDATE id = id",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(app_id)
    .bind(open_id)
    .execute(pool)
    .await?;
    // MySQL exposes ascii_bin columns as binary to SQLx; return the UUID as text.
    sqlx::query_scalar(
        "SELECT CAST(id AS CHAR CHARACTER SET utf8mb4) FROM users \
         WHERE wechat_app_id = ? AND wechat_open_id = ?",
    )
    .bind(app_id)
    .bind(open_id)
    .fetch_one(pool)
    .await
}

struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: &'static str,
}

impl ApiError {
    fn auth_required() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "AUTH_REQUIRED",
            "请重新登录后再试",
        )
    }
    fn auth_unavailable() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "AUTH_UNAVAILABLE",
            "会话服务暂时不可用，请稍后重试",
        )
    }
    fn session_error(error: session::SessionError) -> Self {
        match error {
            session::SessionError::Invalid => Self::auth_required(),
            session::SessionError::Unavailable => Self::auth_unavailable(),
        }
    }
    fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
        }
    }
    fn invalid_request() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "INVALID_REQUEST",
            "请提供有效的微信登录凭证 code",
        )
    }
    fn wechat_unavailable() -> Self {
        Self::new(
            StatusCode::BAD_GATEWAY,
            "WECHAT_UNAVAILABLE",
            "微信登录服务暂时不可用，请稍后重试",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        struct ErrorBody {
            error: ErrorDetail,
        }
        #[derive(Serialize)]
        struct ErrorDetail {
            code: &'static str,
            message: &'static str,
        }
        let authenticate = self.code == "AUTH_REQUIRED";
        let mut response = (
            self.status,
            Json(ErrorBody {
                error: ErrorDetail {
                    code: self.code,
                    message: self.message,
                },
            }),
        )
            .into_response();
        if authenticate {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, "Bearer".parse().unwrap());
        }
        response
    }
}

#[cfg(test)]
mod tests;
