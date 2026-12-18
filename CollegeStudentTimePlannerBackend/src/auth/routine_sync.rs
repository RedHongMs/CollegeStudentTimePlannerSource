use std::{collections::HashMap, time::SystemTime};

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, put},
};
use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{MySql, MySqlPool, QueryBuilder, Transaction};
use uuid::Uuid;

use super::{ApiError, AppState, identity, privacy};

const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const ROWS_PER_INSERT: usize = 2_000;
const MINIMUM_PARTICIPANTS: i64 = 5;
const HUNDREDTHS_PER_DAY: u32 = 144_000;
pub(super) const CATEGORIES: [&str; 13] = [
    "sleep",
    "meals",
    "education",
    "work",
    "household",
    "exercise",
    "leisure",
    "travel",
    "health",
    "social",
    "unpaid_work",
    "personal",
    "other",
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct SyncScope(u8);

impl SyncScope {
    pub(super) const PRODUCTION: Self = Self(0);
    pub(super) const DEVELOPMENT: Self = Self(1);
}

pub(super) fn routes() -> Router<AppState> {
    let scoped = |base: &str, scope| {
        Router::new()
            .route(base, get(status))
            .route(&format!("{base}/consent"), put(enable).delete(revoke))
            .route(
                &format!("{base}/data"),
                put(sync).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
            )
            .route(&format!("{base}/summary"), get(summary))
            .layer(Extension(scope))
    };
    scoped("/api/routine-sync", SyncScope::PRODUCTION)
        .merge(scoped("/api/routine-sync-dev", SyncScope::DEVELOPMENT))
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct SyncStatus {
    enabled: bool,
    grant_id: Option<String>,
    last_synced_at: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SyncRequest {
    grant_id: String,
    days: Vec<DailySummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DailySummary {
    date: String,
    coverage_minutes: f64,
    minutes_by_category: HashMap<String, f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    from_date: Option<String>,
    to_date: Option<String>,
    minimum_participants: i64,
    participant_count: Option<i64>,
    observed_days: Option<i64>,
    pub(super) rows: Vec<SummaryRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SummaryRow {
    pub(super) category: String,
    pub(super) minutes_per_day: f64,
}

fn unavailable(_: sqlx::Error) -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "ROUTINE_SYNC_UNAVAILABLE",
        "云端作息统计暂时不可用，请稍后重试",
    )
}

fn invalid_data() -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "INVALID_ROUTINE_SYNC_DATA",
        "请提交截至今天的有效活动时长，分类时长合计须等于记录覆盖时长",
    )
}

fn request<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, ApiError> {
    body.map(|Json(value)| value).map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "ROUTINE_SYNC_TOO_LARGE",
                "同步统计数据过大",
            )
        } else {
            invalid_data()
        }
    })
}

async fn read_status(
    connection: &mut sqlx::MySqlConnection,
    owner: &str,
    scope: SyncScope,
) -> Result<SyncStatus, ApiError> {
    let current: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT CAST(grant_id AS CHAR CHARACTER SET utf8mb4), last_synced_at
         FROM routine_sync_consents WHERE user_id = ? AND sync_scope = ? AND notice_version = ?",
    )
    .bind(owner)
    .bind(scope.0)
    .bind(privacy::ROUTINE_SYNC.version)
    .fetch_optional(connection)
    .await
    .map_err(unavailable)?;
    Ok(
        current.map_or_else(SyncStatus::default, |(grant_id, last_synced_at)| {
            SyncStatus {
                enabled: true,
                grant_id: Some(grant_id),
                last_synced_at,
            }
        }),
    )
}

// Lock a row that exists even when a user has never turned on sync. Grant
// changes, revocations and snapshot writes use the same per-user lock.
async fn lock_owner(
    pool: &MySqlPool,
    owner: &str,
) -> Result<Transaction<'static, MySql>, ApiError> {
    let mut tx = pool.begin().await.map_err(unavailable)?;
    let exists: Option<i64> =
        sqlx::query_scalar("SELECT CAST(1 AS SIGNED) FROM users WHERE id = ? FOR UPDATE")
            .bind(owner)
            .fetch_optional(&mut *tx)
            .await
            .map_err(unavailable)?;
    if exists.is_none() {
        return Err(ApiError::auth_required());
    }
    Ok(tx)
}

async fn status(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
    headers: HeaderMap,
) -> Result<Json<SyncStatus>, ApiError> {
    let claims = identity(&state, &headers).await?;
    let mut connection = state.pool.acquire().await.map_err(unavailable)?;
    read_status(&mut connection, &claims.sub, scope)
        .await
        .map(Json)
}

async fn enable(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
    headers: HeaderMap,
    body: Result<Json<privacy::Consent>, JsonRejection>,
) -> Result<Json<SyncStatus>, ApiError> {
    let claims = identity(&state, &headers).await?;
    privacy::require_consent(Some(&request(body)?), &privacy::ROUTINE_SYNC)?;
    let mut tx = lock_owner(&state.pool, &claims.sub).await?;
    let current = read_status(&mut tx, &claims.sub, scope).await?;
    let result = if current.enabled {
        current
    } else {
        remove_consent(&mut tx, &claims.sub, scope).await?;
        let grant_id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO routine_sync_consents (user_id, sync_scope, notice_version, grant_id) VALUES (?, ?, ?, ?)")
            .bind(&claims.sub)
            .bind(scope.0)
            .bind(privacy::ROUTINE_SYNC.version)
            .bind(&grant_id)
            .execute(&mut *tx)
            .await
            .map_err(unavailable)?;
        SyncStatus {
            enabled: true,
            grant_id: Some(grant_id),
            last_synced_at: None,
        }
    };
    tx.commit().await.map_err(unavailable)?;
    Ok(Json(result))
}

async fn remove_consent(
    connection: &mut sqlx::MySqlConnection,
    owner: &str,
    scope: SyncScope,
) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM routine_sync_consents WHERE user_id = ? AND sync_scope = ?")
        .bind(owner)
        .bind(scope.0)
        .execute(connection)
        .await
        .map_err(unavailable)?;
    Ok(())
}

async fn revoke(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let claims = identity(&state, &headers).await?;
    let mut tx = lock_owner(&state.pool, &claims.sub).await?;
    remove_consent(&mut tx, &claims.sub, scope).await?;
    tx.commit().await.map_err(unavailable)?;
    Ok(StatusCode::NO_CONTENT)
}

fn local_today(now: DateTime<Utc>) -> NaiveDate {
    now.with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap())
        .date_naive()
}

fn hundredths(minutes: f64) -> Result<u32, ApiError> {
    let value = minutes * 100.;
    let rounded = value.round();
    if !(0. ..=f64::from(HUNDREDTHS_PER_DAY)).contains(&value) || (value - rounded).abs() > 1e-6 {
        return Err(invalid_data());
    }
    Ok(rounded as u32)
}

fn snapshot_minutes(
    days: Vec<DailySummary>,
    today: NaiveDate,
) -> Result<Vec<(String, String, u32)>, ApiError> {
    let mut dates = std::collections::HashSet::new();
    let mut records = Vec::new();
    for summary in days {
        let date =
            NaiveDate::parse_from_str(&summary.date, "%Y-%m-%d").map_err(|_| invalid_data())?;
        if date.year() < 1000
            || date > today
            || date.to_string() != summary.date
            || !dates.insert(date)
        {
            return Err(invalid_data());
        }
        let coverage = hundredths(summary.coverage_minutes)?;
        let mut total = 0;
        for (category, minutes) in summary.minutes_by_category {
            if !CATEGORIES.contains(&category.as_str()) {
                return Err(invalid_data());
            }
            let duration = hundredths(minutes)?;
            total += duration;
            if duration > 0 {
                records.push((summary.date.clone(), category, duration));
            }
        }
        if total != coverage {
            return Err(invalid_data());
        }
    }
    Ok(records)
}

async fn sync(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
    headers: HeaderMap,
    body: Result<Json<SyncRequest>, JsonRejection>,
) -> Result<Json<SyncStatus>, ApiError> {
    let claims = identity(&state, &headers).await?;
    let body = request(body)?;
    let mut tx = lock_owner(&state.pool, &claims.sub).await?;
    let mut current = read_status(&mut tx, &claims.sub, scope).await?;
    if current.grant_id.as_deref() != Some(body.grant_id.as_str()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "PRIVACY_CONSENT_REQUIRED",
            "请先阅读当前说明并开启云端同步",
        ));
    }
    let now = DateTime::<Utc>::from(SystemTime::now());
    let records = snapshot_minutes(body.days, local_today(now))?;
    sqlx::query("DELETE FROM routine_sync_minutes WHERE user_id = ? AND sync_scope = ?")
        .bind(&claims.sub)
        .bind(scope.0)
        .execute(&mut *tx)
        .await
        .map_err(unavailable)?;
    for batch in records.chunks(ROWS_PER_INSERT) {
        let mut insert = QueryBuilder::<MySql>::new(
            "INSERT INTO routine_sync_minutes (user_id, sync_scope, day_date, category, hundredths) ",
        );
        insert.push_values(batch, |mut row, (day, category, minutes)| {
            row.push_bind(&claims.sub)
                .push_bind(scope.0)
                .push_bind(day)
                .push_bind(category)
                .push_bind(minutes);
        });
        insert
            .build()
            .execute(&mut *tx)
            .await
            .map_err(unavailable)?;
    }
    let synced_at = now.timestamp_millis();
    sqlx::query(
        "UPDATE routine_sync_consents SET last_synced_at = ? WHERE user_id = ? AND sync_scope = ?",
    )
    .bind(synced_at)
    .bind(&claims.sub)
    .bind(scope.0)
    .execute(&mut *tx)
    .await
    .map_err(unavailable)?;
    tx.commit().await.map_err(unavailable)?;
    current.last_synced_at = Some(synced_at);
    Ok(Json(current))
}

async fn summary(
    State(state): State<AppState>,
    Extension(scope): Extension<SyncScope>,
) -> Result<Json<Summary>, ApiError> {
    aggregate(&state, scope).await.map(Json)
}

pub(super) async fn aggregate(state: &AppState, scope: SyncScope) -> Result<Summary, ApiError> {
    // Counts and category totals come from the same consistent read, including
    // concurrent opt-outs. The denominator is all recorded user-days.
    #[derive(sqlx::FromRow)]
    struct Aggregate {
        participants: i64,
        observed_days: i64,
        from_date: Option<String>,
        to_date: Option<String>,
        category: Option<String>,
        hundredths: Option<i64>,
    }
    let rows: Vec<Aggregate> = sqlx::query_as(
        "WITH eligible AS (
            SELECT m.user_id, m.day_date, m.category, m.hundredths
            FROM routine_sync_minutes m
            JOIN routine_sync_consents c ON c.user_id = m.user_id AND c.sync_scope = m.sync_scope
            JOIN users u ON u.id = m.user_id
            WHERE u.wechat_app_id = ? AND c.notice_version = ? AND m.sync_scope = ?
         ), totals AS (
            SELECT COUNT(DISTINCT user_id) AS participants, COUNT(DISTINCT user_id, day_date) AS observed_days,
                   MIN(day_date) AS from_date, MAX(day_date) AS to_date
            FROM eligible
         ), by_category AS (
            SELECT category, CAST(SUM(hundredths) AS SIGNED) AS hundredths
            FROM eligible
            GROUP BY category
            HAVING COUNT(DISTINCT user_id) >= ?
         )
         SELECT CAST(t.participants AS SIGNED) AS participants, CAST(t.observed_days AS SIGNED) AS observed_days,
                CAST(t.from_date AS CHAR CHARACTER SET utf8mb4) AS from_date,
                CAST(t.to_date AS CHAR CHARACTER SET utf8mb4) AS to_date,
                CAST(b.category AS CHAR CHARACTER SET utf8mb4) AS category, b.hundredths
         FROM totals t LEFT JOIN by_category b ON TRUE
         ORDER BY b.hundredths DESC, b.category",
    )
    .bind(&state.app_id)
    .bind(privacy::ROUTINE_SYNC.version)
    .bind(scope.0)
    .bind(MINIMUM_PARTICIPANTS)
    .fetch_all(&state.pool)
    .await
    .map_err(unavailable)?;
    let (participants, observed) = rows
        .first()
        .map_or((0, 0), |row| (row.participants, row.observed_days));
    let ready = participants >= MINIMUM_PARTICIPANTS;
    let from_date = rows
        .first()
        .filter(|_| ready)
        .and_then(|row| row.from_date.clone());
    let to_date = rows
        .first()
        .filter(|_| ready)
        .and_then(|row| row.to_date.clone());
    let rows = rows
        .into_iter()
        .filter_map(|row| {
            let (category, minutes) = (row.category?, row.hundredths?);
            let minutes_per_day = (minutes as f64 / observed as f64).round() / 100.;
            Some(SummaryRow {
                category,
                minutes_per_day,
            })
        })
        .collect();
    Ok(Summary {
        from_date,
        to_date,
        minimum_participants: MINIMUM_PARTICIPANTS,
        participant_count: ready.then_some(participants),
        observed_days: ready.then_some(observed),
        rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::Request,
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    fn day(date: &str, coverage: f64, categories: &[(&str, f64)]) -> DailySummary {
        DailySummary {
            date: date.into(),
            coverage_minutes: coverage,
            minutes_by_category: categories
                .iter()
                .map(|(category, minutes)| (category.to_string(), *minutes))
                .collect(),
        }
    }

    #[test]
    fn accepts_history_and_today_but_rejects_future_dates_and_inconsistent_totals() {
        let now = DateTime::parse_from_rfc3339("2026-12-09T16:00:00Z")
            .unwrap()
            .to_utc();
        let today = local_today(now);
        let accepted = snapshot_minutes(
            vec![
                day(
                    "2026-10-01",
                    510.25,
                    &[("sleep", 480.25), ("education", 30.)],
                ),
                day("2026-12-10", 45., &[("exercise", 45.)]),
            ],
            today,
        )
        .ok()
        .unwrap();
        assert_eq!(accepted.len(), 3);
        assert!(accepted.contains(&("2026-10-01".into(), "sleep".into(), 48_025)));
        assert!(accepted.contains(&("2026-12-10".into(), "exercise".into(), 4_500)));
        for invalid in [
            day("2026-12-11", 30., &[("education", 30.)]),
            day("2026-12-09", 30., &[("education", 30.), ("work", 15.)]),
            day("2026-12-09", 30., &[("work_study", 30.)]),
            day("2026-12-09", 0.001, &[("work", 0.001)]),
        ] {
            assert!(snapshot_minutes(vec![invalid], today).is_err());
        }
        assert!(
            snapshot_minutes(
                vec![
                    day("2026-12-09", 5., &[("work", 5.)]),
                    day("2026-12-09", 5., &[("work", 5.)])
                ],
                today,
            )
            .is_err()
        );
    }

    async fn call(
        app: &Router,
        method: &str,
        suffix: &str,
        bearer: Option<&str>,
        body: Value,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("/api/routine-sync{suffix}"))
            .header("content-type", "application/json");
        if let Some(bearer) = bearer {
            request = request.header("authorization", format!("Bearer {bearer}"));
        }
        let response = app
            .clone()
            .oneshot(request.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 32 * 1024).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn routes_reject_writes_without_a_verified_session() {
        let pool = sqlx::mysql::MySqlPoolOptions::new()
            .connect_lazy("mysql://test:test@127.0.0.1/test")
            .unwrap();
        let state = AppState::new(pool, "test-app".into(), "test-secret".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let app = super::super::router(state);
        for (method, suffix) in [
            ("GET", ""),
            ("PUT", "/consent"),
            ("PUT", "/data"),
            ("DELETE", "/consent"),
        ] {
            assert_eq!(
                call(&app, method, suffix, None, json!({})).await.0,
                StatusCode::UNAUTHORIZED
            );
        }
    }

    #[tokio::test]
    #[ignore = "Requires a test MySQL 8.4 database in TEST_ROUTINE_SYNC_MYSQL_URL"]
    async fn grant_snapshot_summary_and_revocation_are_scoped() {
        let pool = MySqlPool::connect(&std::env::var("TEST_ROUTINE_SYNC_MYSQL_URL").unwrap())
            .await
            .unwrap();
        sqlx::migrate!().run(&pool).await.unwrap();
        let app_id = format!("sync-test-{}", Uuid::new_v4());
        let state = AppState::new(pool.clone(), app_id.clone(), "test-secret".into())
            .unwrap()
            .with_session_secret(&"a".repeat(64))
            .unwrap();
        let sessions = state.sessions.as_ref().unwrap().clone();
        let router = super::super::router(state);
        let today = local_today(DateTime::<Utc>::from(SystemTime::now()));
        let first_day = (today - chrono::Days::new(60)).to_string();
        let day = today.to_string();
        let consent = json!({
            "purpose": privacy::ROUTINE_SYNC.purpose,
            "version": privacy::ROUTINE_SYNC.version,
            "accepted": true
        });
        let mut contributors = Vec::new();
        for index in 0..MINIMUM_PARTICIPANTS {
            let user =
                super::super::find_or_create_user(&pool, &app_id, &format!("fixture-{index}"))
                    .await
                    .unwrap();
            let session = sessions.issue(&user).await.unwrap();
            let bearer = Some(session.as_str());
            assert_eq!(
                call(&router, "GET", "", bearer, Value::Null).await.1["enabled"],
                false
            );
            assert_eq!(
                call(
                    &router,
                    "PUT",
                    "/data",
                    bearer,
                    json!({"grantId": "unknown", "days": []})
                )
                .await
                .0,
                StatusCode::CONFLICT
            );
            let (code, grant) = call(&router, "PUT", "/consent", bearer, consent.clone()).await;
            assert_eq!(code, StatusCode::OK);
            let id = &grant["grantId"];
            let data = json!({"grantId": id, "days": [
                {"date": first_day, "coverageMinutes": 480, "minutesByCategory": {"sleep": 480}},
                {"date": day, "coverageMinutes": 360, "minutesByCategory": {"sleep": 360}}
            ]});
            for _ in 0..2 {
                assert_eq!(
                    call(&router, "PUT", "/data", bearer, data.clone()).await.0,
                    StatusCode::OK
                );
            }
            assert_eq!(
                call(&router, "GET", "-dev", bearer, Value::Null).await.1["enabled"],
                false
            );
            assert_eq!(
                call(&router, "PUT", "-dev/data", bearer, data).await.0,
                StatusCode::CONFLICT
            );
            let (code, dev_grant) =
                call(&router, "PUT", "-dev/consent", bearer, consent.clone()).await;
            assert_eq!(code, StatusCode::OK);
            assert_ne!(dev_grant["grantId"], *id);
            let sample = json!({"grantId": dev_grant["grantId"], "days": [{"date": day, "coverageMinutes": 90, "minutesByCategory": {"sleep": 90}}]});
            assert_eq!(
                call(&router, "PUT", "-dev/data", bearer, sample).await.0,
                StatusCode::OK
            );
            let summary = call(&router, "GET", "/summary", None, Value::Null).await;
            assert_eq!(summary.0, StatusCode::OK);
            if index + 1 < MINIMUM_PARTICIPANTS {
                assert!(summary.1["participantCount"].is_null());
            } else {
                assert_eq!(summary.1["participantCount"], MINIMUM_PARTICIPANTS);
                assert_eq!(summary.1["observedDays"], MINIMUM_PARTICIPANTS * 2);
                assert_eq!(summary.1["fromDate"], first_day);
                assert_eq!(summary.1["toDate"], day);
                assert_eq!(
                    summary.1["rows"],
                    json!([{"category": "sleep", "minutesPerDay": 420.}])
                );
            }
            contributors.push((session, grant));
        }
        let (session, old) = &contributors[0];
        let bearer = Some(session.as_str());
        assert_eq!(
            call(&router, "DELETE", "/consent", bearer, Value::Null)
                .await
                .0,
            StatusCode::NO_CONTENT
        );
        assert!(
            call(&router, "GET", "/summary", None, Value::Null).await.1["participantCount"]
                .is_null()
        );
        assert_eq!(
            call(&router, "GET", "-dev/summary", None, Value::Null)
                .await
                .1["rows"],
            json!([{"category": "sleep", "minutesPerDay": 90.}])
        );
        let (_, new) = call(&router, "PUT", "/consent", bearer, consent).await;
        assert_ne!(new["grantId"], old["grantId"]);
        assert_eq!(
            call(
                &router,
                "PUT",
                "/data",
                bearer,
                json!({"grantId": old["grantId"], "days": []})
            )
            .await
            .0,
            StatusCode::CONFLICT
        );
        sqlx::query("DELETE FROM users WHERE wechat_app_id = ?")
            .bind(app_id)
            .execute(&pool)
            .await
            .unwrap();
    }
}
