use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, FromRequestParts, Query, Request};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use bridge_core::preferences::PreferenceError;
use bridge_core::validate::ValidationError;
use bridge_core::workspace::LayoutError;
use bridge_git::GitError;
use bridge_storage::StorageError;
use serde::Serialize;
use serde::de::DeserializeOwned;

#[derive(Debug, Clone)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    retry_after: Option<u64>,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            retry_after: None,
        }
    }

    pub fn too_many(code: &'static str, message: impl Into<String>, retry_after: u64) -> Self {
        Self {
            retry_after: Some(retry_after),
            ..Self::new(StatusCode::TOO_MANY_REQUESTS, code, message)
        }
    }

    pub fn not_found(what: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("{what} not found"),
        )
    }

    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, code, message)
    }

    pub fn unprocessable(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, message)
    }

    pub fn bad_request(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, code, message)
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        tracing::error!(%error, "request failed");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal",
            "an internal error occurred; see the daemon log for details",
        )
    }

    pub fn unauthorized() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "this browser is not authorized; run `agent-bridge open` to open an authorized window",
        )
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", message)
    }

    pub const fn code(&self) -> &'static str {
        self.code
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl From<bridge_git::DestinationError> for ApiError {
    fn from(error: bridge_git::DestinationError) -> Self {
        Self::unprocessable("unsafe_destination", error.to_string())
    }
}

#[derive(Serialize)]
struct ErrorBody<'a> {
    error: ErrorDetail<'a>,
}

#[derive(Serialize)]
struct ErrorDetail<'a> {
    code: &'a str,
    message: &'a str,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorBody {
            error: ErrorDetail {
                code: self.code,
                message: &self.message,
            },
        };
        let mut response = (self.status, Json(body)).into_response();
        if let Some(seconds) = self.retry_after {
            response
                .headers_mut()
                .insert(axum::http::header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

impl From<StorageError> for ApiError {
    fn from(error: StorageError) -> Self {
        match error {
            StorageError::Conflict(what) => {
                Self::conflict("already_exists", format!("{what} already exists"))
            }
            StorageError::Invalid(message) => Self::unprocessable("invalid_input", message),
            busy if busy.is_busy() => {
                tracing::warn!(error = %busy, "a request met a busy database");
                Self {
                    retry_after: Some(5),
                    ..Self::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "storage_busy",
                        "the database is busy, held by another program or a slow disk: nothing was saved; try again",
                    )
                }
            }
            other => Self::internal(other),
        }
    }
}

impl From<LayoutError> for ApiError {
    fn from(error: LayoutError) -> Self {
        Self::unprocessable("invalid_layout", error.to_string())
    }
}

impl From<PreferenceError> for ApiError {
    fn from(error: PreferenceError) -> Self {
        Self::unprocessable("invalid_preferences", error.to_string())
    }
}

impl From<ValidationError> for ApiError {
    fn from(error: ValidationError) -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_input",
            error.to_string(),
        )
    }
}

impl From<GitError> for ApiError {
    fn from(error: GitError) -> Self {
        let (status, code) = match &error {
            GitError::NotInstalled => (StatusCode::SERVICE_UNAVAILABLE, "git_not_installed"),
            GitError::MissingDirectory(_) | GitError::DestinationParentMissing(_) => {
                (StatusCode::UNPROCESSABLE_ENTITY, "missing_directory")
            }
            GitError::NotADirectory(_) => (StatusCode::UNPROCESSABLE_ENTITY, "not_a_directory"),
            GitError::NonUnicodePath => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_path"),
            GitError::NotARepository(_) => (StatusCode::UNPROCESSABLE_ENTITY, "not_a_repository"),
            GitError::UnsafeRepository(_) => {
                (StatusCode::UNPROCESSABLE_ENTITY, "unsafe_repository")
            }
            GitError::InvalidUrl(_) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_url"),
            GitError::DestinationExists(_) => (StatusCode::CONFLICT, "destination_exists"),
            GitError::AuthenticationRequired => {
                (StatusCode::BAD_GATEWAY, "authentication_required")
            }
            GitError::InvalidBranch(_) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_branch"),
            GitError::InvalidReference(_) => {
                (StatusCode::UNPROCESSABLE_ENTITY, "invalid_reference")
            }
            GitError::UnknownReference(_) => {
                (StatusCode::UNPROCESSABLE_ENTITY, "unknown_reference")
            }
            GitError::BranchExists(_) => (StatusCode::CONFLICT, "branch_exists"),
            GitError::BranchInUse(_) => (StatusCode::CONFLICT, "branch_in_use"),
            GitError::Locked(_) => (StatusCode::CONFLICT, "git_lock"),
            GitError::PermissionDenied(_) => (StatusCode::FORBIDDEN, "permission_denied"),
            GitError::OutputTooLarge => (StatusCode::BAD_GATEWAY, "output_too_large"),
            GitError::Busy => (StatusCode::SERVICE_UNAVAILABLE, "git_busy"),
            GitError::Timeout => (StatusCode::SERVICE_UNAVAILABLE, "git_timeout"),
            GitError::UnexpectedOutput(_) | GitError::Failed(_) | GitError::Io(_) => {
                (StatusCode::BAD_GATEWAY, "git_failed")
            }
        };
        Self::new(status, code, error.to_string())
    }
}

pub struct ApiJson<T>(pub T);

impl<T, S> FromRequest<S> for ApiJson<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(request, state).await {
            Ok(Json(value)) => Ok(Self(value)),
            Err(rejection) => Err(json_rejection(&rejection)),
        }
    }
}

/// Query parameters that answer a malformed value with a JSON error, as the
/// rest of the API does.
pub struct ApiQuery<T>(pub T);

impl<T, S> FromRequestParts<S> for ApiQuery<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match Query::<T>::from_request_parts(parts, state).await {
            Ok(Query(value)) => Ok(Self(value)),
            Err(rejection) => Err(ApiError::bad_request(
                "invalid_query",
                rejection.body_text(),
            )),
        }
    }
}

fn json_rejection(rejection: &JsonRejection) -> ApiError {
    let status = rejection.status();
    let code = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "payload_too_large"
    } else {
        "invalid_json"
    };
    ApiError::new(status, code, rejection.body_text())
}
