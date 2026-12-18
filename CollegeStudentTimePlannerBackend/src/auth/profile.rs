use super::{ApiError, AppState, identity};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{
        DefaultBodyLimit, State,
        rejection::{BytesRejection, JsonRejection},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, FixedOffset, NaiveDate, Utc};
use image::{ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use std::{io::Cursor, time::SystemTime};

const MAX_AVATAR: usize = 1024 * 1024;
static IMAGE_JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
struct Fields {
    nickname: String,
    gender: Gender,
    birthday: Option<String>,
    bio: String,
}

#[derive(Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Gender {
    Male,
    Female,
    Private,
}
impl Gender {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Male => "male",
            Self::Female => "female",
            Self::Private => "private",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    #[serde(flatten)]
    fields: Fields,
    has_avatar: bool,
}
#[derive(Serialize)]
struct Saved {
    profile: Option<Profile>,
}

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/profile", get(read).put(save).delete(remove))
        .route(
            "/api/profile/avatar",
            get(avatar)
                .put(save_avatar)
                .delete(remove_avatar)
                .layer(DefaultBodyLimit::max(MAX_AVATAR)),
        )
}

fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_PROFILE",
        "请检查昵称、性别、生日和简介格式",
    )
}
fn unavailable<T>(_: T) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "PROFILE_UNAVAILABLE",
        "云端资料暂时不可用",
    )
}
fn invalid_avatar() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_AVATAR",
        "请选择有效的 PNG 或 JPEG 图片，尺寸不超过2048像素",
    )
}
fn too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "AVATAR_TOO_LARGE",
        "头像图片不能超过1 MiB",
    )
}

fn today() -> NaiveDate {
    DateTime::<Utc>::from(SystemTime::now())
        .with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap())
        .date_naive()
}

impl Fields {
    fn validate(self, today: NaiveDate) -> Result<Self, ApiError> {
        self.validate_with_bio_limit(today, 30)
    }
    fn validate_with_bio_limit(
        mut self,
        today: NaiveDate,
        bio_limit: usize,
    ) -> Result<Self, ApiError> {
        self.nickname = self.nickname.trim().to_owned();
        self.bio = self.bio.trim().to_owned();
        if self.nickname.chars().count() > 20
            || self.bio.chars().count() > bio_limit
            || self.nickname.chars().any(char::is_control)
            || self
                .bio
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
        {
            return Err(invalid());
        }
        if let Some(value) = &self.birthday {
            let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| invalid())?;
            if value.len() != 10
                || date.format("%Y-%m-%d").to_string() != *value
                || date > today
                || date < NaiveDate::from_ymd_opt(1900, 1, 1).unwrap()
            {
                return Err(invalid());
            }
        }
        Ok(self)
    }
}

pub(super) fn valid_backup_fields(
    nickname: &str,
    gender: &str,
    birthday: &Option<String>,
    bio: &str,
) -> bool {
    if nickname.chars().count() > 20 || bio.chars().count() > 200 {
        return false;
    }
    let gender = match gender {
        "male" => Gender::Male,
        "female" => Gender::Female,
        "private" => Gender::Private,
        _ => return false,
    };
    Fields {
        nickname: nickname.into(),
        gender,
        birthday: birthday.clone(),
        bio: bio.into(),
    }
    .validate_with_bio_limit(today(), 200)
    .is_ok()
}

async fn owner(state: &AppState, headers: &HeaderMap) -> Result<String, ApiError> {
    if headers
        .get("x-forwarded-proto")
        .is_some_and(|v| v == "http")
    {
        return Err(ApiError::new(
            StatusCode::UPGRADE_REQUIRED,
            "PROFILE_HTTPS_REQUIRED",
            "云端资料请使用 HTTPS",
        ));
    }
    Ok(identity(state, headers).await?.sub)
}

async fn load(state: &AppState, owner: &str) -> Result<Saved, ApiError> {
    let row: Option<(String,String,Option<String>,String,i64)> = sqlx::query_as("SELECT nickname,CAST(gender AS CHAR CHARACTER SET utf8mb4),CAST(DATE_FORMAT(birthday,'%Y-%m-%d') AS CHAR CHARACTER SET utf8mb4),bio,CAST(avatar IS NOT NULL AS SIGNED) FROM user_profiles WHERE user_id=?")
        .bind(owner).fetch_optional(&state.pool).await.map_err(unavailable)?;
    let profile = row.map(|(nickname, gender, birthday, bio, avatar)| {
        let gender = match gender.as_str() {
            "male" => Gender::Male,
            "female" => Gender::Female,
            _ => Gender::Private,
        };
        Profile {
            fields: Fields {
                nickname,
                gender,
                birthday,
                bio,
            },
            has_avatar: avatar != 0,
        }
    });
    Ok(Saved { profile })
}

async fn read(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Saved>, ApiError> {
    let owner = owner(&state, &headers).await?;
    Ok(Json(load(&state, &owner).await?))
}
async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Fields>, JsonRejection>,
) -> Result<Json<Saved>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let Json(fields) = body.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "PROFILE_TOO_LARGE",
                "资料请求过大",
            )
        } else {
            invalid()
        }
    })?;
    let fields = fields.validate(today())?;
    sqlx::query("INSERT INTO user_profiles(user_id,nickname,gender,birthday,bio) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE nickname=VALUES(nickname),gender=VALUES(gender),birthday=VALUES(birthday),bio=VALUES(bio)")
        .bind(&owner).bind(fields.nickname).bind(fields.gender.as_str()).bind(fields.birthday).bind(fields.bio).execute(&state.pool).await.map_err(unavailable)?;
    Ok(Json(load(&state, &owner).await?))
}
async fn remove(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let owner = owner(&state, &headers).await?;
    sqlx::query("DELETE FROM user_profiles WHERE user_id=?")
        .bind(owner)
        .execute(&state.pool)
        .await
        .map_err(unavailable)?;
    Ok(StatusCode::NO_CONTENT)
}

fn normalize_image(data: &[u8], mime: &str) -> Result<Vec<u8>, ApiError> {
    let format = image::guess_format(data).map_err(|_| invalid_avatar())?;
    if !matches!(
        (mime, format),
        ("image/png", ImageFormat::Png) | ("image/jpeg", ImageFormat::Jpeg)
    ) {
        return Err(invalid_avatar());
    }
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    limits.max_alloc = Some(32 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().map_err(|_| invalid_avatar())?;
    let image = decoded.thumbnail(512, 512);
    let mut output = Cursor::new(Vec::new());
    image
        .write_to(&mut output, ImageFormat::Png)
        .map_err(|_| invalid_avatar())?;
    let output = output.into_inner();
    if output.len() > MAX_AVATAR {
        return Err(too_large());
    }
    Ok(output)
}

async fn avatar(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let owner = owner(&state, &headers).await?;
    let stored: Option<Option<Vec<u8>>> =
        sqlx::query_scalar("SELECT avatar FROM user_profiles WHERE user_id=?")
            .bind(owner)
            .fetch_optional(&state.pool)
            .await
            .map_err(unavailable)?;
    let data = stored.flatten().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "AVATAR_NOT_FOUND",
            "尚未设置云端头像",
        )
    })?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        data,
    )
        .into_response())
}
async fn save_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Result<Json<Saved>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let data = body.map_err(|_| too_large())?;
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let _permit = IMAGE_JOBS.try_acquire().map_err(|_| {
        ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "PROFILE_BUSY",
            "头像处理繁忙，请稍后再试",
        )
    })?;
    let normalized = tokio::task::spawn_blocking(move || normalize_image(&data, &mime))
        .await
        .map_err(unavailable)??;
    sqlx::query("INSERT INTO user_profiles(user_id,avatar) VALUES (?,?) ON DUPLICATE KEY UPDATE avatar=VALUES(avatar)").bind(&owner).bind(normalized).execute(&state.pool).await.map_err(unavailable)?;
    Ok(Json(load(&state, &owner).await?))
}
async fn remove_avatar(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let owner = owner(&state, &headers).await?;
    sqlx::query("UPDATE user_profiles SET avatar=NULL WHERE user_id=?")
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
        path: &str,
        token: Option<&str>,
        protocol: &str,
        mime: &str,
        body: Vec<u8>,
    ) -> (StatusCode, Vec<u8>) {
        let mut req = Request::builder()
            .method(method)
            .uri(path)
            .header("x-forwarded-proto", protocol)
            .header("content-type", mime);
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let response = app
            .clone()
            .oneshot(req.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        assert_eq!(response.headers()["cache-control"], "no-store");
        (
            status,
            to_bytes(response.into_body(), MAX_AVATAR + 8192)
                .await
                .unwrap()
                .to_vec(),
        )
    }

    #[tokio::test]
    async fn profile_and_avatar_require_authentication_and_https() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://unused:unused@localhost/unused")
            .unwrap();
        let state = AppState::new(pool, "test-app".into(), "unused".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let app = super::super::router(state);
        for path in ["/api/profile", "/api/profile/avatar"] {
            for method in ["GET", "PUT", "DELETE"] {
                assert_eq!(
                    call(
                        &app,
                        method,
                        path,
                        None,
                        "https",
                        "application/json",
                        b"{}".to_vec()
                    )
                    .await
                    .0,
                    StatusCode::UNAUTHORIZED
                );
                assert_eq!(
                    call(
                        &app,
                        method,
                        path,
                        None,
                        "http",
                        "application/json",
                        b"{}".to_vec()
                    )
                    .await
                    .0,
                    StatusCode::UPGRADE_REQUIRED
                );
            }
        }
    }

    #[tokio::test]
    #[ignore = "Requires isolated MySQL in TEST_PROFILE_MYSQL_URL"]
    async fn profile_avatar_roundtrip_isolation_and_independent_updates() {
        let pool = sqlx::MySqlPool::connect(&std::env::var("TEST_PROFILE_MYSQL_URL").unwrap())
            .await
            .unwrap();
        sqlx::migrate!().run(&pool).await.unwrap();
        let app_id = format!("profile-test-{}", uuid::Uuid::new_v4());
        let state = AppState::new(pool.clone(), app_id.clone(), "unused".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let mut tokens = Vec::new();
        for openid in ["first", "second"] {
            let user = super::super::find_or_create_user(&pool, &app_id, openid)
                .await
                .unwrap();
            tokens.push(state.sessions.as_ref().unwrap().issue(&user).await.unwrap());
        }
        let app = super::super::router(state);
        let api = |method: &'static str,
                   path: &'static str,
                   index: usize,
                   mime: &'static str,
                   body: Vec<u8>| {
            call(
                &app,
                method,
                path,
                Some(tokens[index].as_str()),
                "https",
                mime,
                body,
            )
        };
        let (status, bytes) = api("GET", "/api/profile", 0, "application/json", vec![]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(),
            json!({"profile":null})
        );
        let fields =
            json!({"nickname":"学生","gender":"female","birthday":"2004-02-29","bio":"测试简介"});
        assert_eq!(
            api(
                "PUT",
                "/api/profile",
                0,
                "application/json",
                fields.to_string().into_bytes()
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(
            api("GET", "/api/profile/avatar", 0, "image/png", vec![])
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        let mut image = Cursor::new(vec![]);
        image::DynamicImage::new_rgb8(600, 300)
            .write_to(&mut image, ImageFormat::Png)
            .unwrap();
        assert_eq!(
            api(
                "PUT",
                "/api/profile/avatar",
                0,
                "image/png",
                image.into_inner()
            )
            .await
            .0,
            StatusCode::OK
        );
        let (status, bytes) = api("GET", "/api/profile/avatar", 0, "image/png", vec![]).await;
        assert_eq!(status, StatusCode::OK);
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (512, 256));
        let (_, bytes) = api("GET", "/api/profile", 0, "application/json", vec![]).await;
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["profile"]["hasAvatar"], true);
        assert_eq!(body["profile"]["nickname"], "学生");
        assert_eq!(
            api(
                "PUT",
                "/api/profile",
                0,
                "application/json",
                fields.to_string().into_bytes()
            )
            .await
            .0,
            StatusCode::OK
        );
        assert_eq!(
            api("GET", "/api/profile/avatar", 1, "image/png", vec![])
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        let (_, bytes) = api("GET", "/api/profile", 1, "application/json", vec![]).await;
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(),
            json!({"profile":null})
        );
        assert_eq!(
            api(
                "PUT",
                "/api/profile/avatar",
                0,
                "image/png",
                b"bad".to_vec()
            )
            .await
            .0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            api("GET", "/api/profile/avatar", 0, "image/png", vec![])
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            api(
                "PUT",
                "/api/profile/avatar",
                0,
                "image/png",
                vec![0; MAX_AVATAR + 1]
            )
            .await
            .0,
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(
            api("DELETE", "/api/profile/avatar", 1, "image/png", vec![])
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            api("GET", "/api/profile/avatar", 0, "image/png", vec![])
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            api("DELETE", "/api/profile/avatar", 0, "image/png", vec![])
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        let (_, bytes) = api("GET", "/api/profile", 0, "application/json", vec![]).await;
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["profile"]["hasAvatar"], false);
        assert_eq!(body["profile"]["bio"], "测试简介");
        assert_eq!(
            api("DELETE", "/api/profile", 0, "application/json", vec![])
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        let (_, bytes) = api("GET", "/api/profile", 0, "application/json", vec![]).await;
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(),
            json!({"profile":null})
        );
        sqlx::query("DELETE FROM users WHERE wechat_app_id=?")
            .bind(app_id)
            .execute(&pool)
            .await
            .unwrap();
    }
    #[test]
    fn validates_optional_values_unicode_and_real_birthdays() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        for birthday in [json!(null), json!("2004-02-29")] {
            let fields: Fields = serde_json::from_value(
                json!({"nickname":" 学生 ","gender":"private","birthday":birthday,"bio":" 简介 "}),
            )
            .unwrap();
            let fields = fields.validate(day).ok().unwrap();
            assert_eq!(fields.nickname, "学生");
            assert_eq!(fields.bio, "简介");
        }
        for (key, value) in [
            ("nickname", json!("字".repeat(21))),
            ("bio", json!("字".repeat(31))),
            ("gender", json!("unknown")),
            ("birthday", json!("2026-02-30")),
            ("birthday", json!("2026-12-19")),
            ("birthday", json!("2000-1-01")),
            ("avatarPath", json!("local")),
        ] {
            let mut body = json!({"nickname":"","gender":"private","birthday":null,"bio":""});
            body[key] = value;
            assert!(match serde_json::from_value::<Fields>(body) {
                Ok(fields) => fields.validate(day).is_err(),
                Err(_) => true,
            });
        }
    }
    #[test]
    fn avatars_must_decode_match_type_and_have_bounded_dimensions() {
        let mut output = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(600, 300)
            .write_to(&mut output, ImageFormat::Png)
            .unwrap();
        let normalized = normalize_image(output.get_ref(), "image/png").ok().unwrap();
        let decoded = image::load_from_memory(&normalized).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (512, 256));
        assert!(normalize_image(output.get_ref(), "image/jpeg").is_err());
        assert!(normalize_image(b"<svg/>", "image/png").is_err());
        output = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2049, 1)
            .write_to(&mut output, ImageFormat::Png)
            .unwrap();
        assert!(normalize_image(output.get_ref(), "image/png").is_err());
    }
}
