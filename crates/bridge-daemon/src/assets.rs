use axum::body::Body;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;

use crate::error::ApiError;

#[derive(Embed)]
#[folder = "../../web/dist"]
#[allow_missing = true]
struct Assets;

pub fn has_web_interface() -> bool {
    Assets::get("index.html").is_some()
}

pub async fn serve(uri: Uri) -> Response {
    let path = uri.path();
    if path.starts_with("/api/") || path.starts_with("/ws/") {
        return ApiError::not_found("endpoint").into_response();
    }
    let requested = path.trim_start_matches('/');
    if requested
        .split('/')
        .any(|segment| segment == ".." || segment.contains(['\\', ':']))
    {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let file = if requested.is_empty() {
        "index.html"
    } else {
        requested
    };
    let (name, content) = match Assets::get(file) {
        Some(content) => (file, content),
        None if !file.contains('.') => match Assets::get("index.html") {
            Some(content) => ("index.html", content),
            None => return missing_interface(),
        },
        None if file == "index.html" => return missing_interface(),
        None => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };
    let cache = if name.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    Response::builder()
        .header(CONTENT_TYPE, content.metadata.mimetype())
        .header(CACHE_CONTROL, cache)
        .body(Body::from(content.data.into_owned()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn missing_interface() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        "The web interface is not included in this build. Run `npm run build` in web/ and rebuild Agent Bridge.",
    )
        .into_response()
}
