//! Shared v1 actual-event contract.
use chrono::{DateTime, FixedOffset};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Debug, PartialEq, Eq)]
pub enum EventError {
    InvalidFormat,
    InvalidTimestamp,
    InvalidInterval,
    InvalidState,
    InvalidMetadata,
}
impl std::fmt::Display for EventError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never include event contents in error messages.
        write!(f, "Invalid event: {self:?}")
    }
}
impl std::error::Error for EventError {}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    Sleep,
    Meals,
    Education,
    Work,
    Household,
    Exercise,
    Leisure,
    Travel,
    Health,
    Social,
    UnpaidWork,
    Personal,
    Other,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Manual,
    Timer,
}
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    InProgress,
    Completed,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
pub enum TimeZone {
    #[serde(rename = "Asia/Shanghai")]
    Shanghai,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntervalMode {
    Interval,
}

// No Debug implementation: accidental debug logging must not reveal event text/times.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActualInterval {
    pub mode: IntervalMode,
    pub start_at: String,
    // Explicit null is required while running; missing endAt must not silently become null.
    #[serde(deserialize_with = "required_nullable")]
    pub end_at: Option<String>,
}

fn required_nullable<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Option::<String>::deserialize(deserializer)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventRecord {
    pub schema_version: u8,
    pub event_id: String,
    pub title: String,
    pub category: Category,
    pub source: Source,
    pub status: Status,
    pub time_zone: TimeZone,
    pub actual: ActualInterval,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "non_null_note"
    )]
    pub note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn non_null_note<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

impl EventRecord {
    /// Parsing is untrusted input validation, not session authorization or upload consent.
    pub fn from_json(bytes: &[u8]) -> Result<Self, EventError> {
        if bytes.len() > 1024 * 1024 {
            return Err(EventError::InvalidFormat);
        }
        let record: Self = serde_json::from_slice(bytes).map_err(|_| EventError::InvalidFormat)?;
        record.validate()?;
        Ok(record)
    }

    /// A future authenticated caller can pass this buffer to encrypted storage.
    /// Dropping this buffer clears it; owned strings and caller copies need separate lifecycle care.
    pub fn to_json(&self) -> Result<Zeroizing<Vec<u8>>, EventError> {
        self.validate()?;
        serde_json::to_vec(self)
            .map(Zeroizing::new)
            .map_err(|_| EventError::InvalidFormat)
    }

    pub fn validate(&self) -> Result<(), EventError> {
        let id = Uuid::parse_str(&self.event_id).map_err(|_| EventError::InvalidMetadata)?;
        if self.schema_version != 1
            || id.get_version_num() != 4
            || id.get_variant() != uuid::Variant::RFC4122
            || id.to_string() != self.event_id
            || self.title.trim().is_empty()
            || self.title.chars().count() > 120
            || self.note.as_ref().is_some_and(|n| n.chars().count() > 1000)
        {
            return Err(EventError::InvalidMetadata);
        }
        let created = timestamp(&self.created_at)?;
        let updated = timestamp(&self.updated_at)?;
        if updated < created {
            return Err(EventError::InvalidMetadata);
        }
        let start = timestamp(&self.actual.start_at)?;
        match (self.source, self.status, &self.actual.end_at) {
            (Source::Timer, Status::InProgress, None) => Ok(()),
            (_, Status::Completed, Some(end)) => {
                if timestamp(end)? <= start {
                    return Err(EventError::InvalidInterval);
                }
                Ok(())
            }
            _ => Err(EventError::InvalidState),
        }
    }

    /// Completed duration only. Running events have no final duration.
    pub fn duration_millis(&self) -> Result<Option<i64>, EventError> {
        self.validate()?;
        self.actual
            .end_at
            .as_ref()
            .map(|end| Ok((timestamp(end)? - timestamp(&self.actual.start_at)?).num_milliseconds()))
            .transpose()
    }
}

fn timestamp(value: &str) -> Result<DateTime<FixedOffset>, EventError> {
    let body = value
        .strip_suffix('Z')
        .or_else(|| value.strip_suffix("+08:00"))
        .ok_or(EventError::InvalidTimestamp)?;
    let bytes = body.as_bytes();
    if !(19..=23).contains(&bytes.len())
        || bytes[..4] == *b"0000"
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || !bytes[..19]
            .iter()
            .enumerate()
            .all(|(i, c)| matches!(i, 4 | 7 | 10 | 13 | 16) || c.is_ascii_digit())
        || (bytes.len() > 19
            && (bytes.len() < 21
                || bytes[19] != b'.'
                || !bytes[20..].iter().all(u8::is_ascii_digit)))
        || bytes[17] > b'5'
    {
        return Err(EventError::InvalidTimestamp);
    }
    DateTime::parse_from_rfc3339(value).map_err(|_| EventError::InvalidTimestamp)
}

#[cfg(test)]
mod tests;
