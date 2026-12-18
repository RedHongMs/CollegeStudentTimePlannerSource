use super::*;
use serde_json::{Value, json};

const MANUAL: &[u8] = include_bytes!("../../schemas/examples/manual-event-v1.json");
const TIMER: &[u8] = include_bytes!("../../schemas/examples/timer-event-v1.json");

fn parse(value: &Value) -> Result<EventRecord, EventError> {
    EventRecord::from_json(&serde_json::to_vec(value).unwrap())
}
fn manual() -> Value {
    serde_json::from_slice(MANUAL).unwrap()
}

#[test]
fn shared_examples_roundtrip_and_compute_cross_midnight_duration() {
    for input in [MANUAL, TIMER] {
        let event = EventRecord::from_json(input).unwrap();
        let encoded = event.to_json().unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&encoded).unwrap(),
            serde_json::from_slice::<Value>(input).unwrap()
        );
    }
    assert_eq!(
        EventRecord::from_json(MANUAL)
            .unwrap()
            .duration_millis()
            .unwrap(),
        Some(460 * 60 * 1000)
    );
    assert_eq!(
        EventRecord::from_json(TIMER)
            .unwrap()
            .duration_millis()
            .unwrap(),
        None
    );
}

#[test]
fn same_instants_in_utc_and_millisecond_precision_are_preserved() {
    let mut event = manual();
    event["actual"]["startAt"] = json!("2026-11-17T15:50:00.001Z");
    event["actual"]["endAt"] = json!("2026-11-18T07:30:00.002+08:00");
    assert_eq!(
        parse(&event).unwrap().duration_millis().unwrap(),
        Some(27_600_001)
    );
    event["actual"]["endAt"] = json!("2026-11-17T23:50:00.001+08:00");
    assert!(matches!(parse(&event), Err(EventError::InvalidInterval)));
}

#[test]
fn status_source_and_end_must_agree() {
    for (source, status, end, valid) in [
        (
            "manual",
            "completed",
            json!("2026-11-18T07:30:00+08:00"),
            true,
        ),
        (
            "timer",
            "completed",
            json!("2026-11-18T07:30:00+08:00"),
            true,
        ),
        ("timer", "in_progress", Value::Null, true),
        ("manual", "in_progress", Value::Null, false),
        (
            "timer",
            "in_progress",
            json!("2026-11-18T07:30:00+08:00"),
            false,
        ),
        ("manual", "completed", Value::Null, false),
    ] {
        let mut event = manual();
        event["source"] = json!(source);
        event["status"] = json!(status);
        event["actual"]["endAt"] = end;
        assert_eq!(parse(&event).is_ok(), valid);
    }
}

#[test]
fn rejects_wrong_dates_offsets_and_syntax_without_panics() {
    for invalid in [
        "",
        "x",
        "2026-02-30T23:50:00+08:00",
        "2026-11-17T23:50:60+08:00",
        "0000-11-17T23:50:00+08:00",
        "2026-11-17T23:50:00",
        "23:50",
        "2026-11-17T23:50:00-00:00",
        "2026-11-17T23:50:00+09:00",
        "2026-11-17 23:50:00+08:00",
        "2026-11-17T23:50:00.1234+08:00",
        "2026-11-17T23:50:00.Z",
        "🔥🔥🔥🔥🔥🔥Z",
    ] {
        let mut event = manual();
        event["actual"]["startAt"] = json!(invalid);
        assert!(matches!(parse(&event), Err(EventError::InvalidTimestamp)));
    }
    let mut event = manual();
    event["actual"]["startAt"] = json!("2026-11-18T08:00:00+08:00");
    assert!(matches!(parse(&event), Err(EventError::InvalidInterval)));
}

#[test]
fn unknown_missing_null_and_obsolete_fields_are_rejected() {
    for (field, value) in [
        ("planned", Value::Null),
        ("userId", json!("other")),
        ("category", json!("unknown_category")),
        ("category", json!("course")),
        ("category", json!("study")),
        ("category", json!("club")),
        ("category", json!("work_study")),
        ("timeZone", json!("UTC")),
        ("status", json!("planned")),
        ("note", Value::Null),
    ] {
        let mut event = manual();
        event[field] = value;
        assert!(matches!(parse(&event), Err(EventError::InvalidFormat)));
    }
    let mut event: Value = serde_json::from_slice(TIMER).unwrap();
    event["actual"].as_object_mut().unwrap().remove("endAt");
    assert!(parse(&event).is_err());
    let mut event = manual();
    event["actual"] = json!({"mode":"duration","date":"2026-11-18","durationSeconds":5400});
    assert!(parse(&event).is_err());
}

#[test]
fn metadata_validates_ids_versions_edit_order_and_unicode_lengths() {
    for (field, value) in [
        ("schemaVersion", json!(2)),
        ("eventId", json!("not-an-id")),
        ("eventId", json!("EA372D20-D5C1-46F7-9063-7DFBCDD84FD0")),
        ("eventId", json!("ea372d20-d5c1-16f7-9063-7dfbcdd84fd0")),
        ("title", json!(" \t\n")),
        ("title", json!("界".repeat(121))),
        ("note", json!("界".repeat(1001))),
        ("updatedAt", json!("2026-11-18T07:59:59+08:00")),
    ] {
        let mut event = manual();
        event[field] = value;
        assert!(matches!(parse(&event), Err(EventError::InvalidMetadata)));
    }
    let mut event = manual();
    event["title"] = json!("🌙".repeat(120));
    event["note"] = json!("界".repeat(1000));
    assert!(parse(&event).is_ok());
    // Invalid mutations cannot bypass validation through serialization.
    let mut record = parse(&event).unwrap();
    record.schema_version = 2;
    assert!(record.to_json().is_err());
}
