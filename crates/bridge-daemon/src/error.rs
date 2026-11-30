use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{FromRequest, Request};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use bridge_core::preferences::PreferenceError;
use bridge_core::validate::ValidationError;
use bridge_core::workspace::LayoutError;
use bridge_git::GitError;
use bridge_storage::StorageError;
use serde::Serialize;
use serde::de::DeserializeOwned;

#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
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
        (self.status, Json(body)).into_response()
    }
}

impl From<StorageError> for ApiError {
    fn from(error: StorageError) -> Self {
        match error {
            StorageError::Conflict(what) => {
                Self::conflict("already_exists", format!("{what} already exists"))
            }
            StorageError::Invalid(message) => Self::unprocessable("invalid_input", message),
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
        let code = match &error {
            GitError::NotInstalled => "git_not_installed",
            GitError::MissingDirectory(_) => "missing_directory",
            GitError::NotADirectory(_) => "not_a_directory",
            GitError::NonUnicodePath => "invalid_path",
            GitError::NotARepository(_) => "not_a_repository",
            GitError::UnsafeRepository(_) => "unsafe_repository",
            GitError::InvalidUrl(_) => "invalid_url",
            GitError::DestinationExists(_) => "destination_exists",
            GitError::DestinationParentMissing(_) => "missing_directory",
            GitError::AuthenticationRequired => "authentication_required",
            GitError::Timeout => "git_timeout",
            GitError::Failed(_) | GitError::Io(_) => "git_failed",
        };
        let status = match &error {
            GitError::NotInstalled | GitError::Timeout => StatusCode::SERVICE_UNAVAILABLE,
            GitError::DestinationExists(_) => StatusCode::CONFLICT,
            GitError::Failed(_) | GitError::Io(_) | GitError::AuthenticationRequired => {
                StatusCode::BAD_GATEWAY
            }
            _ => StatusCode::UNPROCESSABLE_ENTITY,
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

fn json_rejection(rejection: &JsonRejection) -> ApiError {
    let status = rejection.status();
    let code = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "payload_too_large"
    } else {
        "invalid_json"
    };
    ApiError::new(status, code, rejection.body_text())
}
