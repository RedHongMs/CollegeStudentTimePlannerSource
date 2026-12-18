use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use time_planner_backend::storage::VaultTransit;
use tower::ServiceExt;

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    token: &str,
    body: Value,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(format!("/api/cloud-storage{path}"))
                .header("content-type", "application/json")
                .header("x-forwarded-proto", "https")
                .header("authorization", format!("Bearer {token}"))
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), MAX_BODY + 4096)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}
async fn count(pool: &MySqlPool, table: &str, owner: &str) -> i64 {
    // Table names below are test constants, never external input.
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table} WHERE user_id=?"))
        .bind(owner)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "Requires isolated TEST_CLOUD_DATA_URL / TEST_CLOUD_KEYS_URL / TEST_CLOUD_VAULT_ADDR / TEST_CLOUD_VAULT_TOKEN"]
async fn encrypted_snapshot_roundtrip_conflicts_pause_cleanup_and_legacy_deletion() {
    let pool = MySqlPool::connect(&std::env::var("TEST_CLOUD_DATA_URL").unwrap())
        .await
        .unwrap();
    let keys = MySqlPool::connect(&std::env::var("TEST_CLOUD_KEYS_URL").unwrap())
        .await
        .unwrap();
    sqlx::migrate!().run(&pool).await.unwrap();
    time_planner_backend::storage::migrate_keys(&keys)
        .await
        .unwrap();
    let vault = VaultTransit::new(
        std::env::var("TEST_CLOUD_VAULT_ADDR").unwrap(),
        &std::env::var("TEST_CLOUD_VAULT_TOKEN").unwrap(),
    )
    .unwrap();
    let app_id = format!("cloud-test-{}", Uuid::new_v4());
    let state = AppState::new(pool.clone(), app_id.clone(), "unused".into())
        .unwrap()
        .with_session_secret(&"a".repeat(64))
        .unwrap()
        .with_cloud_store(Some(EncryptedStore::new(
            pool.clone(),
            keys.clone(),
            vault.clone(),
        )));
    let owner = super::super::find_or_create_user(&pool, &app_id, "first")
        .await
        .unwrap();
    let other = super::super::find_or_create_user(&pool, &app_id, "second")
        .await
        .unwrap();
    let token = state
        .sessions
        .as_ref()
        .unwrap()
        .issue(&owner)
        .await
        .unwrap();
    let second = state
        .sessions
        .as_ref()
        .unwrap()
        .issue(&other)
        .await
        .unwrap();
    let app = super::super::router(state.clone());
    let store = state.cloud_store.as_ref().unwrap();
    let mut snapshot = super::tests::sample();
    let event: Value = serde_json::from_str(include_str!(
        "../../../schemas/examples/manual-event-v1.json"
    ))
    .unwrap();
    snapshot["events"] = json!([event]);
    snapshot["events"][0]["note"] = json!("unique-cloud-private-note");
    snapshot["profile"]["bio"] = json!("字".repeat(200));
    use aes_gcm::aead::rand_core::{OsRng, RngCore};
    let mut pixels = vec![0u8; 800 * 800 * 3];
    OsRng.fill_bytes(&mut pixels);
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgb8(image::RgbImage::from_raw(800, 800, pixels).unwrap())
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    snapshot["backgroundImage"] =
        json!({"mimeType":"image/png","dataBase64":STANDARD.encode(image.get_ref())});
    snapshot["appearance"]["background"] = json!("image");
    assert!(snapshot.to_string().len() > 1024 * 1024);
    let initial = call(&app, "GET", "", &token, Value::Null).await;
    assert_eq!(initial.0, StatusCode::OK);
    assert_eq!(initial.1["revision"], 0);
    assert_eq!(initial.1["enabled"], false);
    let consent =
        json!({"purpose":"cloud_storage","version":privacy::CLOUD_STORAGE.version,"accepted":true});
    let invalid = call(
        &app,
        "PUT",
        "/consent",
        &token,
        json!({"purpose":"routine_sync","version":privacy::ROUTINE_SYNC.version,"accepted":true}),
    )
    .await;
    assert_eq!(invalid.0, StatusCode::CONFLICT);
    let grant = call(&app, "PUT", "/consent", &token, consent.clone()).await;
    assert_eq!(grant.0, StatusCode::OK);
    assert_eq!(
        call(&app, "PUT", "/consent", &token, consent.clone())
            .await
            .1["grantId"],
        grant.1["grantId"]
    );
    let request = json!({"grantId":grant.1["grantId"],"baseRevision":0,"writeId":Uuid::new_v4().to_string(),"snapshot":snapshot});
    let saved = call(&app, "PUT", "/snapshot", &token, request.clone()).await;
    assert_eq!(saved.0, StatusCode::OK);
    assert_eq!(saved.1["revision"], 1);
    assert_eq!(saved.1["eventCount"], 1);
    assert_eq!(
        call(&app, "GET", "/snapshot", &token, Value::Null).await.1["snapshot"],
        snapshot
    );
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, request.clone())
            .await
            .1["revision"],
        1
    );
    assert_eq!(count(&pool, "encrypted_records", &owner).await, 1);
    assert_eq!(count(&keys, "wrapped_data_keys", &owner).await, 1);
    let ciphertext: Vec<u8> =
        sqlx::query_scalar("SELECT ciphertext FROM encrypted_records WHERE user_id=?")
            .bind(&owner)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(
        !ciphertext
            .windows(b"unique-cloud-private-note".len())
            .any(|window| window == b"unique-cloud-private-note")
    );
    let mut changed = request.clone();
    changed["snapshot"]["profile"]["nickname"] = json!("changed");
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, changed).await.0,
        StatusCode::CONFLICT
    );
    let mut stale = request.clone();
    stale["writeId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, stale).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "GET", "/snapshot", &second, Value::Null).await.1["snapshot"],
        Value::Null
    );
    assert_eq!(
        call(&app, "PUT", "/snapshot", &second, request.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    // A key-service failure must not replace the existing readable snapshot.
    let bad_vault = VaultTransit::new("http://127.0.0.1:1".into(), "unused".into()).unwrap();
    let bad = super::super::router(state.clone().with_cloud_store(Some(EncryptedStore::new(
        pool.clone(),
        keys.clone(),
        bad_vault,
    ))));
    let mut next = request.clone();
    next["baseRevision"] = json!(1);
    next["writeId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(
        call(&bad, "PUT", "/snapshot", &token, next.clone()).await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(
        call(&app, "GET", "/snapshot", &token, Value::Null).await.1["snapshot"],
        snapshot
    );
    assert_eq!(
        call(&app, "DELETE", "/consent", &token, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, request.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        call(&app, "GET", "/snapshot", &token, Value::Null).await.1["snapshot"],
        snapshot
    );
    let renewed = call(&app, "PUT", "/consent", &token, consent).await;
    assert_ne!(renewed.1["grantId"], grant.1["grantId"]);
    next["grantId"] = renewed.1["grantId"].clone();
    let saved = call(&app, "PUT", "/snapshot", &token, next.clone()).await;
    assert_eq!(saved.0, StatusCode::OK);
    assert_eq!(saved.1["revision"], 2);
    assert_eq!(count(&pool, "encrypted_records", &owner).await, 1);
    assert_eq!(count(&keys, "wrapped_data_keys", &owner).await, 1);
    // Simulate cancellation between registration, key write, data write and pointer commit.
    for phase in 0..3 {
        let prepared = store
            .prepare_cloud_snapshot(Uuid::parse_str(&owner).unwrap(), b"abandoned snapshot")
            .await
            .unwrap();
        let record = prepared.record_id();
        let key = prepared.key_id();
        sqlx::query("INSERT INTO cloud_storage_blobs(user_id,record_id,key_id) VALUES (?,?,?)")
            .bind(&owner)
            .bind(record.to_string())
            .bind(key.to_string())
            .execute(&pool)
            .await
            .unwrap();
        if phase == 1 {
            sqlx::query("INSERT INTO wrapped_data_keys(id,user_id,wrapped_key) VALUES (?,?,?)")
                .bind(key.to_string())
                .bind(&owner)
                .bind("vault:v1:test-only-placeholder")
                .execute(&keys)
                .await
                .unwrap();
        }
        if phase == 2 {
            store.persist_cloud_snapshot(prepared).await.unwrap();
        }
    }
    assert_eq!(
        call(&app, "GET", "", &token, Value::Null).await.1["pendingCleanup"],
        true
    );
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, next.clone()).await.1["revision"],
        2
    );
    assert_eq!(count(&pool, "cloud_storage_blobs", &owner).await, 1);
    assert_eq!(count(&pool, "encrypted_records", &owner).await, 1);
    assert_eq!(count(&keys, "wrapped_data_keys", &owner).await, 1);
    assert_eq!(
        call(&app, "GET", "/snapshot", &token, Value::Null).await.1["snapshot"],
        snapshot
    );
    // Legacy copies are visible and are deleted only with explicit includeLegacy.
    sqlx::query("INSERT INTO user_profiles(user_id,nickname) VALUES (?,?)")
        .bind(&owner)
        .bind("legacy")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO user_profiles(user_id,nickname) VALUES (?,?)")
        .bind(&other)
        .bind("other")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO user_appearance(user_id,settings) VALUES (?,?)")
        .bind(&owner)
        .bind(snapshot["appearance"].to_string())
        .execute(&pool)
        .await
        .unwrap();
    let status = call(&app, "GET", "", &token, Value::Null).await.1;
    assert_eq!(status["legacyProfile"], true);
    assert_eq!(status["legacyAppearance"], true);
    assert_eq!(
        call(
            &app,
            "DELETE",
            "/snapshot",
            &token,
            json!({"baseRevision":1})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let unavailable_keys = sqlx::mysql::MySqlPoolOptions::new()
        .acquire_timeout(Duration::from_millis(500))
        .connect_lazy("mysql://unused:unused@127.0.0.1:1/unused")
        .unwrap();
    let failing = super::super::router(state.clone().with_cloud_store(Some(EncryptedStore::new(
        pool.clone(),
        unavailable_keys,
        vault,
    ))));
    assert_eq!(
        call(
            &failing,
            "DELETE",
            "/snapshot",
            &token,
            json!({"baseRevision":2})
        )
        .await
        .0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    let paused = call(&app, "GET", "", &token, Value::Null).await.1;
    assert_eq!(paused["enabled"], false);
    assert_eq!(paused["hasSnapshot"], false);
    assert_eq!(paused["pendingCleanup"], true);
    assert_eq!(paused["revision"], 3);
    let removed = call(
        &app,
        "DELETE",
        "/snapshot",
        &token,
        json!({"baseRevision":3}),
    )
    .await;
    assert_eq!(removed.0, StatusCode::OK);
    assert_eq!(removed.1["pendingCleanup"], false);
    assert_eq!(removed.1["legacyProfile"], true);
    assert_eq!(count(&pool, "cloud_storage_blobs", &owner).await, 0);
    assert_eq!(count(&pool, "encrypted_records", &owner).await, 0);
    assert_eq!(count(&keys, "wrapped_data_keys", &owner).await, 0);
    let removed = call(
        &app,
        "DELETE",
        "/snapshot",
        &token,
        json!({"baseRevision":3,"includeLegacy":true}),
    )
    .await;
    assert_eq!(removed.0, StatusCode::OK);
    assert_eq!(removed.1["legacyProfile"], false);
    assert_eq!(removed.1["legacyAppearance"], false);
    assert_eq!(count(&pool, "user_profiles", &other).await, 1);
    assert_eq!(
        call(&app, "PUT", "/snapshot", &token, next).await.0,
        StatusCode::CONFLICT
    );
    sqlx::query("DELETE FROM users WHERE wechat_app_id=?")
        .bind(app_id)
        .execute(&pool)
        .await
        .unwrap();
}
