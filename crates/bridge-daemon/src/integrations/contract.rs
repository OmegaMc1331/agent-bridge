//! Which version of the integration API a request asks for, and what each
//! version shows to a caller limited to some resources.
//!
//! Sequence numbers, the newest and oldest sequence, and the rowid cursors of
//! notifications count every event and notification of the workspace. Version
//! 1.0 gives them to every caller; version 1.1 gives them only to callers that
//! reach every resource and pages everyone else with the ids of events and
//! notifications, which are random and reveal nothing. A caller limited to
//! some resources must ask for 1.1 to read events or notifications.

use axum::extract::FromRequestParts;
use axum::http::StatusCode;
use axum::http::request::Parts;
use bridge_core::supervision::{Notification, SupervisionEvent};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

use super::{Access, Resources};
use crate::error::ApiError;

pub const HEADER: &str = "agent-bridge-api-version";
pub const VERSIONS: [&str; 2] = ["1.0", "1.1"];

/// The ids of events or notifications that 1.1 clients page with.
#[derive(Debug, Default, Deserialize)]
pub struct IdCursors {
    pub after_id: Option<Uuid>,
    pub before_id: Option<Uuid>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Contract {
    V1_0,
    V1_1,
}

impl<S: Send + Sync> FromRequestParts<S> for Contract {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, ApiError> {
        let Some(value) = parts.headers.get(HEADER) else {
            return Ok(Self::V1_0);
        };
        match value.to_str().map(str::trim) {
            Ok("1.0") => Ok(Self::V1_0),
            Ok("1.1") => Ok(Self::V1_1),
            _ => Err(ApiError::bad_request(
                "unsupported_api_version",
                format!(
                    "Agent-Bridge-API-Version must be one of {}",
                    VERSIONS.join(", ")
                ),
            )),
        }
    }
}

/// Whether the caller may see numbers that count the whole workspace.
pub fn sees_sequences(access: &Access) -> bool {
    matches!(access.resources(), Resources::All {})
}

/// Refuses an event or notification route to a 1.0 client whose token is
/// limited to some resources, since 1.0 answers carry global sequences.
pub fn require_paging(contract: Contract, access: &Access) -> Result<(), ApiError> {
    if contract == Contract::V1_0 && !sees_sequences(access) {
        return Err(ApiError::bad_request(
            "api_version_required",
            "this token is limited to some resources: send Agent-Bridge-API-Version: 1.1 \
             and page with after_id and before_id",
        ));
    }
    Ok(())
}

/// Refuses a numeric cursor from a caller that may not see sequences.
pub fn refuse_sequence_cursor(access: &Access, given: bool) -> Result<(), ApiError> {
    if given && !sees_sequences(access) {
        return Err(ApiError::bad_request(
            "invalid_cursor",
            "this token pages with after_id and before_id, not with sequences",
        ));
    }
    Ok(())
}

pub fn unknown_cursor() -> ApiError {
    ApiError::new(
        StatusCode::GONE,
        "cursor_unknown",
        "this event or notification is no longer kept or is not visible to this token; \
         read the newest page and go on from there",
    )
}

fn without(value: Value, field: &str) -> Value {
    let mut value = value;
    if let Some(object) = value.as_object_mut() {
        object.remove(field);
    }
    value
}

pub fn event(event: &SupervisionEvent, access: &Access) -> Value {
    let value = serde_json::to_value(event).unwrap_or(Value::Null);
    if sees_sequences(access) {
        value
    } else {
        without(value, "sequence")
    }
}

pub fn notification(notification: &Notification, access: &Access) -> Value {
    let value = serde_json::to_value(notification).unwrap_or(Value::Null);
    if sees_sequences(access) {
        value
    } else {
        without(value, "event_sequence")
    }
}
