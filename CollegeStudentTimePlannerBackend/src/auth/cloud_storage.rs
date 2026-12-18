use super::{ApiError, AppState, appearance, identity, privacy, profile};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{MySqlConnection, MySqlPool};
use std::{
    collections::HashSet,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use time_planner_backend::{
    events::{EventRecord, Status},
    storage::EncryptedStore,
};
use uuid::Uuid;
use zeroize::Zeroizing;

const MAX_BODY: usize = 16 * 1024 * 1024;
const MAX_EVENTS: usize = 10_000;
#[cfg(test)]
mod integration;
static SNAPSHOT_JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Image {
    mime_type: String,
    data_base64: String,
}
impl Image {
    fn validate(&self, limit: usize) -> Result<(), ApiError> {
        if self.data_base64.len() > limit.div_ceil(3) * 4 {
            return Err(invalid());
        }
        let data = STANDARD.decode(&self.data_base64).map_err(|_| invalid())?;
        if data.len() > limit {
            return Err(invalid());
        }
        let format = image::guess_format(&data).map_err(|_| invalid())?;
        if !matches!(
            (self.mime_type.as_str(), format),
            ("image/png", image::ImageFormat::Png)
                | ("image/jpeg", image::ImageFormat::Jpeg)
                | ("image/webp", image::ImageFormat::WebP)
                | ("image/gif", image::ImageFormat::Gif)
                | ("image/bmp", image::ImageFormat::Bmp)
        ) {
            return Err(invalid());
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    nickname: String,
    gender: String,
    birthday: Option<String>,
    bio: String,
    avatar: Option<Image>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    country: String,
    age: String,
    survey_key: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Comparison {
    survey_enabled: bool,
    group_enabled: bool,
    selection: Option<Selection>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    schema_version: u8,
    events: Vec<EventRecord>,
    profile: Profile,
    appearance: appearance::Settings,
    background_image: Option<Image>,
    comparison: Comparison,
}
impl Snapshot {
    fn validate(&self) -> Result<(), ApiError> {
        if self.schema_version != 1 || self.events.len() > MAX_EVENTS {
            return Err(invalid());
        }
        let mut ids = HashSet::new();
        let mut running = 0;
        for event in &self.events {
            event.validate().map_err(|_| invalid())?;
            if !ids.insert(&event.event_id) {
                return Err(invalid());
            }
            if matches!(event.status, Status::InProgress) {
                running += 1;
            }
        }
        if running > 1
            || !profile::valid_backup_fields(
                &self.profile.nickname,
                &self.profile.gender,
                &self.profile.birthday,
                &self.profile.bio,
            )
        {
            return Err(invalid());
        }
        self.appearance.validate().map_err(|_| invalid())?;
        if self.appearance.uses_image() && self.background_image.is_none() {
            return Err(invalid());
        }
        if let Some(image) = &self.profile.avatar {
            image.validate(1024 * 1024)?;
        }
        if let Some(image) = &self.background_image {
            image.validate(5 * 1024 * 1024)?;
        }
        if let Some(selection) = &self.comparison.selection {
            for text in [&selection.country, &selection.age, &selection.survey_key] {
                if text.trim().is_empty() || text.chars().count() > 256 {
                    return Err(invalid());
                }
            }
        }
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SaveRequest {
    grant_id: String,
    base_revision: u64,
    write_id: String,
    snapshot: Snapshot,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeleteRequest {
    base_revision: u64,
    #[serde(default)]
    include_legacy: bool,
}
#[derive(Default, sqlx::FromRow)]
struct Row {
    enabled: u8,
    notice_version: String,
    grant_id: Option<String>,
    revision: u64,
    record_id: Option<String>,
    last_synced_at: Option<i64>,
    event_count: u32,
    snapshot_bytes: u32,
    last_write_id: Option<String>,
    last_digest: Option<Vec<u8>>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudStatus {
    enabled: bool,
    grant_id: Option<String>,
    revision: u64,
    has_snapshot: bool,
    last_synced_at: Option<i64>,
    event_count: u32,
    snapshot_bytes: u32,
    last_write_id: Option<String>,
    legacy_profile: bool,
    legacy_appearance: bool,
    pending_cleanup: bool,
}
impl Row {
    fn status(&self) -> CloudStatus {
        let enabled = self.enabled == 1
            && self.notice_version == privacy::CLOUD_STORAGE.version
            && self.grant_id.is_some();
        CloudStatus {
            enabled,
            grant_id: if enabled { self.grant_id.clone() } else { None },
            revision: self.revision,
            has_snapshot: self.record_id.is_some(),
            last_synced_at: self.last_synced_at,
            event_count: self.event_count,
            snapshot_bytes: self.snapshot_bytes,
            last_write_id: self.last_write_id.clone(),
            legacy_profile: false,
            legacy_appearance: false,
            pending_cleanup: false,
        }
    }
    fn check_write(&self, request: &SaveRequest, digest: &[u8]) -> Result<bool, ApiError> {
        if !self.status().enabled || self.grant_id.as_deref() != Some(&request.grant_id) {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "CLOUD_CONSENT_REQUIRED",
                "请重新确认自动云备份授权",
            ));
        }
        if self.last_write_id.as_deref() == Some(&request.write_id) {
            if self.last_digest.as_deref() == Some(digest) {
                return Ok(true);
            }
            return Err(conflict());
        }
        if self.revision != request.base_revision {
            return Err(conflict());
        }
        Ok(false)
    }
}
#[derive(Serialize)]
struct Download {
    revision: u64,
    snapshot: Option<Snapshot>,
}

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/cloud-storage", get(status))
        .route("/api/cloud-storage/consent", put(enable).delete(pause))
        .route(
            "/api/cloud-storage/snapshot",
            get(download)
                .put(save)
                .delete(clear)
                .layer(DefaultBodyLimit::max(MAX_BODY))
                .layer(middleware::from_fn(snapshot_budget)),
        )
}
async fn snapshot_budget(request: Request, next: Next) -> Response {
    let Ok(_permit) = SNAPSHOT_JOBS.try_acquire() else {
        return ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "CLOUD_STORAGE_BUSY",
            "云备份繁忙，请稍后重试",
        )
        .into_response();
    };
    match tokio::time::timeout(Duration::from_secs(60), next.run(request)).await {
        Ok(response) => response,
        Err(_) => ApiError::new(
            StatusCode::GATEWAY_TIMEOUT,
            "CLOUD_STORAGE_TIMEOUT",
            "云备份请求超时，请先核对云端状态",
        )
        .into_response(),
    }
}
fn invalid() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_CLOUD_SNAPSHOT",
        "云备份格式、图片大小或记录状态无效",
    )
}
fn unavailable<T>(_: T) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "CLOUD_STORAGE_UNAVAILABLE",
        "加密云备份暂时不可用，请保留本机数据后重试",
    )
}
fn conflict() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "CLOUD_REVISION_CONFLICT",
        "云端版本已变化，请选择恢复或明确覆盖后重试",
    )
}
fn body<T>(request: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    request.map(|Json(value)| value).map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "CLOUD_SNAPSHOT_TOO_LARGE",
                "云备份请求不能超过16 MiB",
            )
        } else {
            invalid()
        }
    })
}
async fn owner(state: &AppState, headers: &HeaderMap) -> Result<String, ApiError> {
    if headers
        .get("x-forwarded-proto")
        .is_some_and(|v| v == "http")
    {
        return Err(ApiError::new(
            StatusCode::UPGRADE_REQUIRED,
            "CLOUD_STORAGE_HTTPS_REQUIRED",
            "自动云备份请使用 HTTPS",
        ));
    }
    Ok(identity(state, headers).await?.sub)
}
fn store(state: &AppState) -> Result<Arc<EncryptedStore>, ApiError> {
    state.cloud_store.clone().ok_or_else(|| unavailable(()))
}
fn id(value: &str) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(value).map_err(|_| invalid())?;
    if id.get_version_num() != 4 || id.to_string() != value {
        return Err(invalid());
    }
    Ok(id)
}
const SELECT: &str = "SELECT enabled,CAST(notice_version AS CHAR CHARACTER SET utf8mb4) AS notice_version,CAST(grant_id AS CHAR CHARACTER SET utf8mb4) AS grant_id,revision,CAST(record_id AS CHAR CHARACTER SET utf8mb4) AS record_id,last_synced_at,event_count,snapshot_bytes,CAST(last_write_id AS CHAR CHARACTER SET utf8mb4) AS last_write_id,last_digest FROM cloud_storage_state WHERE user_id=?";
async fn read_row(
    connection: &mut MySqlConnection,
    owner: &str,
    lock: bool,
) -> Result<Option<Row>, ApiError> {
    let query = format!("{SELECT}{}", if lock { " FOR UPDATE" } else { "" });
    sqlx::query_as(&query)
        .bind(owner)
        .fetch_optional(connection)
        .await
        .map_err(unavailable)
}
async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<CloudStatus>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let mut connection = state.pool.acquire().await.map_err(unavailable)?;
    let result = read_row(&mut connection, &owner, false)
        .await?
        .unwrap_or_default()
        .status();
    drop(connection);
    reply(&state, &owner, result).await
}

async fn reply(
    state: &AppState,
    owner: &str,
    mut result: CloudStatus,
) -> Result<Json<CloudStatus>, ApiError> {
    let (profile,appearance,pending):(i64,i64,i64)=sqlx::query_as("SELECT CAST(EXISTS(SELECT 1 FROM user_profiles WHERE user_id=?) AS SIGNED),CAST(EXISTS(SELECT 1 FROM user_appearance WHERE user_id=?) AS SIGNED),CAST(EXISTS(SELECT 1 FROM cloud_storage_blobs b LEFT JOIN cloud_storage_state s ON s.user_id=b.user_id WHERE b.user_id=? AND (s.record_id IS NULL OR s.record_id<>CONVERT(b.record_id USING utf8mb4) COLLATE utf8mb4_bin)) AS SIGNED)")
        .bind(owner).bind(owner).bind(owner).fetch_one(&state.pool).await.map_err(unavailable)?;
    result.legacy_profile = profile != 0;
    result.legacy_appearance = appearance != 0;
    result.pending_cleanup = pending != 0;
    Ok(Json(result))
}
async fn enable(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<privacy::Consent>, JsonRejection>,
) -> Result<Json<CloudStatus>, ApiError> {
    let owner = owner(&state, &headers).await?;
    store(&state)?;
    privacy::require_consent(Some(&body(request)?), &privacy::CLOUD_STORAGE)?;
    let mut tx = state.pool.begin().await.map_err(unavailable)?;
    sqlx::query("INSERT IGNORE INTO cloud_storage_state(user_id) VALUES (?)")
        .bind(&owner)
        .execute(&mut *tx)
        .await
        .map_err(unavailable)?;
    let row = read_row(&mut tx, &owner, true)
        .await?
        .ok_or_else(|| unavailable(()))?;
    if !row.status().enabled {
        sqlx::query(
            "UPDATE cloud_storage_state SET enabled=1,notice_version=?,grant_id=? WHERE user_id=?",
        )
        .bind(privacy::CLOUD_STORAGE.version)
        .bind(Uuid::new_v4().to_string())
        .bind(&owner)
        .execute(&mut *tx)
        .await
        .map_err(unavailable)?;
    }
    let result = read_row(&mut tx, &owner, false).await?.unwrap().status();
    tx.commit().await.map_err(unavailable)?;
    reply(&state, &owner, result).await
}
async fn pause(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let owner = owner(&state, &headers).await?;
    sqlx::query("UPDATE cloud_storage_state SET enabled=0,grant_id=NULL WHERE user_id=?")
        .bind(owner)
        .execute(&state.pool)
        .await
        .map_err(unavailable)?;
    Ok(StatusCode::NO_CONTENT)
}
async fn download(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Download>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let mut tx = state.pool.begin().await.map_err(unavailable)?;
    let row = read_row(&mut tx, &owner, true).await?.unwrap_or_default();
    let snapshot = if let Some(record) = &row.record_id {
        let bytes = store(&state)?
            .load_cloud_snapshot(id(&owner)?, id(record)?)
            .await
            .map_err(unavailable)?;
        let snapshot: Snapshot = serde_json::from_slice(&bytes).map_err(unavailable)?;
        snapshot.validate().map_err(unavailable)?;
        Some(snapshot)
    } else {
        None
    };
    tx.commit().await.map_err(unavailable)?;
    Ok(Json(Download {
        revision: row.revision,
        snapshot,
    }))
}

async fn cleanup(pool: &MySqlPool, store: &EncryptedStore, owner: &str) -> Result<(), ApiError> {
    let mut tx = pool.begin().await.map_err(unavailable)?;
    let row = read_row(&mut tx, owner, true).await?.unwrap_or_default();
    let records:Vec<(String,String)>=sqlx::query_as("SELECT CAST(record_id AS CHAR CHARACTER SET utf8mb4),CAST(key_id AS CHAR CHARACTER SET utf8mb4) FROM cloud_storage_blobs WHERE user_id=?").bind(owner).fetch_all(&mut *tx).await.map_err(unavailable)?;
    for (record, key) in records {
        if row.record_id.as_deref() == Some(&record) {
            continue;
        }
        store
            .remove_registered(id(owner)?, id(&record)?, id(&key)?)
            .await
            .map_err(unavailable)?;
        sqlx::query("DELETE FROM cloud_storage_blobs WHERE user_id=? AND record_id=?")
            .bind(owner)
            .bind(record)
            .execute(&mut *tx)
            .await
            .map_err(unavailable)?;
    }
    tx.commit().await.map_err(unavailable)?;
    Ok(())
}
async fn save(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveRequest>, JsonRejection>,
) -> Result<Json<CloudStatus>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let store = store(&state)?;
    let request = body(request)?;
    id(&request.write_id)?;
    request.snapshot.validate()?;
    let plaintext = Zeroizing::new(serde_json::to_vec(&request.snapshot).map_err(unavailable)?);
    let digest = Sha256::digest(&plaintext).to_vec();
    let mut tx = state.pool.begin().await.map_err(unavailable)?;
    let row = read_row(&mut tx, &owner, true).await?.ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "CLOUD_CONSENT_REQUIRED",
            "请先开启自动云备份",
        )
    })?;
    if row.check_write(&request, &digest)? {
        let result = row.status();
        tx.commit().await.map_err(unavailable)?;
        if cleanup(&state.pool, &store, &owner).await.is_err() {
            eprintln!("Cloud backup cleanup deferred");
        }
        return reply(&state, &owner, result).await;
    }
    let revision = row.revision.checked_add(1).ok_or_else(|| unavailable(()))?;
    let prepared = store
        .prepare_cloud_snapshot(id(&owner)?, &plaintext)
        .await
        .map_err(unavailable)?;
    let record = prepared.record_id();
    // Register before any key/data write, outside the pointer transaction.
    // Cancellation or an ambiguous write remains safely discoverable for cleanup.
    sqlx::query("INSERT INTO cloud_storage_blobs(user_id,record_id,key_id) VALUES (?,?,?)")
        .bind(&owner)
        .bind(record.to_string())
        .bind(prepared.key_id().to_string())
        .execute(&state.pool)
        .await
        .map_err(unavailable)?;
    store
        .persist_cloud_snapshot(prepared)
        .await
        .map_err(unavailable)?;
    let now = i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(unavailable)?
            .as_millis(),
    )
    .map_err(unavailable)?;
    sqlx::query("UPDATE cloud_storage_state SET revision=?,record_id=?,last_synced_at=?,event_count=?,snapshot_bytes=?,last_write_id=?,last_digest=? WHERE user_id=?")
        .bind(revision).bind(record.to_string()).bind(now).bind(request.snapshot.events.len() as u32).bind(plaintext.len() as u32).bind(request.write_id).bind(digest).bind(&owner).execute(&mut *tx).await.map_err(unavailable)?;
    let result = read_row(&mut tx, &owner, false).await?.unwrap().status();
    // On an ambiguous commit retain the new blob; never risk removing the currently referenced snapshot.
    tx.commit().await.map_err(unavailable)?;
    if cleanup(&state.pool, &store, &owner).await.is_err() {
        eprintln!("Cloud backup cleanup deferred");
    }
    reply(&state, &owner, result).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    pub(super) fn sample() -> Value {
        json!({"schemaVersion":1,"events":[],"profile":{"nickname":"合成","gender":"private","birthday":null,"bio":"","avatar":null},"appearance":{"schemaVersion":1,"theme":"midnight","background":"theme","brightness":50,"transparency":0,"blur":0,"uiTransparency":0,"uiBlur":18},"backgroundImage":null,"comparison":{"surveyEnabled":false,"groupEnabled":false,"selection":null}})
    }
    fn valid(value: Value) -> bool {
        match serde_json::from_value::<Snapshot>(value) {
            Ok(snapshot) => snapshot.validate().is_ok(),
            Err(_) => false,
        }
    }
    #[test]
    fn snapshot_scope_types_images_and_event_consistency_are_validated() {
        assert!(valid(sample()));
        let mut legacy = sample();
        legacy["profile"]["bio"] = json!("字".repeat(200));
        assert!(valid(legacy));
        for (key, value) in [
            ("schemaVersion", json!(2)),
            ("accessToken", json!("must-not-be-backed-up")),
            ("aiReports", json!([])),
        ] {
            let mut data = sample();
            data[key] = value;
            assert!(!valid(data));
        }
        let mut data = sample();
        data["profile"]["bio"] = json!(" ".repeat(201));
        assert!(!valid(data));
        let mut data = sample();
        data["profile"]["gender"] = json!("unknown");
        assert!(!valid(data));
        let mut data = sample();
        data["appearance"]["imagePath"] = json!("local");
        assert!(!valid(data));
        let mut data = sample();
        data["appearance"]["background"] = json!("image");
        assert!(!valid(data));
        let event: Value =
            serde_json::from_str(include_str!("../../schemas/examples/manual-event-v1.json"))
                .unwrap();
        let mut data = sample();
        data["events"] = json!([event.clone()]);
        assert!(valid(data.clone()));
        data["events"] = json!([event.clone(), event]);
        assert!(!valid(data));
        let mut first: Value =
            serde_json::from_str(include_str!("../../schemas/examples/timer-event-v1.json"))
                .unwrap();
        first["status"] = json!("in_progress");
        first["actual"]["endAt"] = Value::Null;
        let mut second = first.clone();
        second["eventId"] = json!(Uuid::new_v4().to_string());
        let mut data = sample();
        data["events"] = json!([first, second]);
        assert!(!valid(data));
        let mut image = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(1, 1)
            .write_to(&mut image, image::ImageFormat::Png)
            .unwrap();
        let mut data = sample();
        data["backgroundImage"] =
            json!({"mimeType":"image/png","dataBase64":STANDARD.encode(image.get_ref())});
        data["appearance"]["background"] = json!("image");
        assert!(valid(data.clone()));
        data["backgroundImage"]["mimeType"] = json!("image/jpeg");
        assert!(!valid(data));
    }
    #[test]
    fn grants_revision_conflicts_and_retry_identifiers_are_independent() {
        let mut request:SaveRequest=serde_json::from_value(json!({"grantId":Uuid::new_v4().to_string(),"baseRevision":7,"writeId":Uuid::new_v4().to_string(),"snapshot":sample()})).unwrap();
        let digest = vec![1; 32];
        let mut row = Row {
            enabled: 1,
            notice_version: privacy::CLOUD_STORAGE.version.into(),
            grant_id: Some(request.grant_id.clone()),
            revision: 7,
            ..Default::default()
        };
        assert!(!row.check_write(&request, &digest).ok().unwrap());
        request.base_revision = 6;
        assert!(row.check_write(&request, &digest).is_err());
        request.base_revision = 7;
        row.last_write_id = Some(request.write_id.clone());
        row.last_digest = Some(digest.clone());
        row.revision = 8;
        assert!(row.check_write(&request, &digest).ok().unwrap());
        assert!(row.check_write(&request, &[2; 32]).is_err());
        row.enabled = 0;
        assert!(row.check_write(&request, &digest).is_err());
        row.enabled = 1;
        row.grant_id = Some(Uuid::new_v4().to_string());
        assert!(row.check_write(&request, &digest).is_err());
        row.grant_id = Some(request.grant_id.clone());
        row.notice_version = "old".into();
        assert!(!row.status().enabled);
        assert!(row.check_write(&request, &digest).is_err());
    }
    #[tokio::test]
    async fn cloud_routes_require_authentication_and_https() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://unused:unused@localhost/unused")
            .unwrap();
        let state = AppState::new(pool, "test-app".into(), "unused".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let app = super::super::router(state);
        for (path, methods) in [
            ("/api/cloud-storage", vec!["GET"]),
            ("/api/cloud-storage/consent", vec!["PUT", "DELETE"]),
            ("/api/cloud-storage/snapshot", vec!["GET", "PUT", "DELETE"]),
        ] {
            for method in methods {
                for (protocol, expected) in [
                    ("https", StatusCode::UNAUTHORIZED),
                    ("http", StatusCode::UPGRADE_REQUIRED),
                ] {
                    let response = app
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(path)
                                .method(method)
                                .header("x-forwarded-proto", protocol)
                                .header("content-type", "application/json")
                                .body(Body::from("{}"))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(response.status(), expected);
                    assert_eq!(response.headers()["cache-control"], "no-store");
                    let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
                    assert!(!bytes.is_empty());
                }
            }
        }
    }
}
async fn clear(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<DeleteRequest>, JsonRejection>,
) -> Result<Json<CloudStatus>, ApiError> {
    let owner = owner(&state, &headers).await?;
    let store = store(&state)?;
    let request = body(request)?;
    let mut tx = state.pool.begin().await.map_err(unavailable)?;
    let row = read_row(&mut tx, &owner, true).await?.unwrap_or_default();
    if row.revision != request.base_revision {
        return Err(conflict());
    }
    if row.record_id.is_some() || row.enabled != 0 {
        let revision = row.revision.checked_add(1).ok_or_else(|| unavailable(()))?;
        sqlx::query("UPDATE cloud_storage_state SET enabled=0,grant_id=NULL,revision=?,record_id=NULL,last_synced_at=NULL,event_count=0,snapshot_bytes=0,last_write_id=NULL,last_digest=NULL WHERE user_id=?").bind(revision).bind(&owner).execute(&mut *tx).await.map_err(unavailable)?;
    }
    if request.include_legacy {
        sqlx::query("DELETE FROM user_profiles WHERE user_id=?")
            .bind(&owner)
            .execute(&mut *tx)
            .await
            .map_err(unavailable)?;
        sqlx::query("DELETE FROM user_appearance WHERE user_id=?")
            .bind(&owner)
            .execute(&mut *tx)
            .await
            .map_err(unavailable)?;
    }
    let result = read_row(&mut tx, &owner, false)
        .await?
        .unwrap_or_default()
        .status();
    tx.commit().await.map_err(unavailable)?;
    cleanup(&state.pool, &store, &owner).await?;
    reply(&state, &owner, result).await
}
