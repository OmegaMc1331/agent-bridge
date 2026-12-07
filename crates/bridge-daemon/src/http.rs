use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::header::{
    AUTHORIZATION, CACHE_CONTROL, CONTENT_SECURITY_POLICY, HOST, ORIGIN, REFERRER_POLICY,
    SEC_WEBSOCKET_PROTOCOL, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};

use crate::auth::Principal;
use crate::error::ApiError;
use crate::integrations::{self, Caller};
use crate::{App, api, assets, repos, supervision, workspace, ws};

const MAX_BODY: usize = 256 * 1024;
const PUBLIC_API: &[&str] = &["/api/v1/health", "/api/v1/auth/exchange"];
const LOOPBACK_NAMES: &[&str] = &["127.0.0.1", "localhost", "[::1]"];

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/v1/health", get(api::health))
        .route("/api/v1/auth/exchange", post(api::exchange))
        .route("/api/v1/auth/launch-code", post(api::launch_code))
        .route("/api/v1/auth/logout", post(api::logout))
        .route("/api/v1/status", get(api::status))
        .route("/api/v1/shutdown", post(api::shutdown))
        .route(
            "/api/v1/projects",
            get(api::list_projects).post(api::import_project),
        )
        .route("/api/v1/projects/clone", post(api::clone_project))
        .route("/api/v1/projects/order", put(workspace::reorder_projects))
        .route(
            "/api/v1/projects/{id}/sessions/order",
            put(workspace::reorder_sessions),
        )
        .route(
            "/api/v1/projects/{id}",
            get(api::get_project)
                .patch(api::update_project)
                .delete(api::delete_project),
        )
        .route(
            "/api/v1/agents",
            get(api::list_profiles).post(api::create_profile),
        )
        .route("/api/v1/agents/presets", get(api::presets))
        .route("/api/v1/agents/validate", post(api::validate_command))
        .route(
            "/api/v1/agents/{id}",
            get(api::get_profile)
                .put(api::update_profile)
                .delete(api::delete_profile),
        )
        .route("/api/v1/agents/{id}/validate", post(api::validate_profile))
        .route(
            "/api/v1/agents/{id}/environment",
            get(api::profile_environment),
        )
        .route(
            "/api/v1/sessions",
            get(api::list_sessions).post(api::create_session),
        )
        .route(
            "/api/v1/sessions/{id}",
            get(api::get_session)
                .patch(api::rename_session)
                .delete(api::delete_session),
        )
        .route("/api/v1/sessions/{id}/stop", post(api::stop_session))
        .route("/api/v1/sessions/{id}/seen", post(api::mark_session_seen))
        .route("/api/v1/sessions/{id}/export", get(api::export_session))
        .route("/api/v1/git/activity", get(api::git_activity))
        .route("/api/v1/supervision", get(supervision::overview))
        .route("/api/v1/supervision/catalog", get(supervision::catalog))
        .route("/api/v1/supervision/events", get(supervision::list_events))
        .route(
            "/api/v1/supervision/events/export",
            get(supervision::export_events),
        )
        .route(
            "/api/v1/supervision/sessions/{id}/metrics",
            get(supervision::metrics),
        )
        .route(
            "/api/v1/supervision/sessions/{id}/executions",
            get(supervision::session_executions),
        )
        .route(
            "/api/v1/notifications",
            get(supervision::list_notifications),
        )
        .route(
            "/api/v1/notifications/read",
            post(supervision::mark_all_notifications),
        )
        .route(
            "/api/v1/notifications/{id}/read",
            post(supervision::mark_notification),
        )
        .route(
            "/api/v1/notifications/{id}",
            delete(supervision::delete_notification),
        )
        .route(
            "/api/v1/notification-rules",
            get(supervision::list_rules).post(supervision::create_rule),
        )
        .route(
            "/api/v1/notification-rules/reset",
            post(supervision::reset_rules),
        )
        .route(
            "/api/v1/notification-rules/{id}",
            put(supervision::update_rule).delete(supervision::delete_rule),
        )
        .route(
            "/api/v1/sessions/{id}/diagnostics",
            get(api::session_diagnostics),
        )
        .route("/api/v1/sessions/{id}/restart", post(api::restart_session))
        .route(
            "/api/v1/workspace",
            get(workspace::get_workspace).put(workspace::put_workspace),
        )
        .route(
            "/api/v1/preferences",
            get(workspace::get_preferences).patch(workspace::patch_preferences),
        )
        .route(
            "/api/v1/layouts",
            get(workspace::list_layouts).post(workspace::create_layout),
        )
        .route(
            "/api/v1/layouts/{id}",
            get(workspace::get_layout)
                .patch(workspace::update_layout)
                .delete(workspace::delete_layout),
        )
        .route(
            "/api/v1/projects/{id}/worktrees",
            get(repos::list_worktrees).post(repos::create_worktree),
        )
        .route(
            "/api/v1/projects/{id}/worktrees/plan",
            post(repos::plan_worktree),
        )
        .route(
            "/api/v1/projects/{id}/worktrees/import",
            post(repos::import_worktree),
        )
        .route("/api/v1/worktrees/{id}", get(repos::get_worktree))
        .route("/api/v1/worktrees/{id}/removal", get(repos::get_removal))
        .route(
            "/api/v1/worktrees/{id}/remove",
            post(repos::remove_worktree),
        )
        .route(
            "/api/v1/worktrees/{id}/forget",
            post(repos::forget_worktree),
        )
        .route(
            "/api/v1/worktrees/{id}/switch-branch",
            post(repos::switch_branch),
        )
        .route(
            "/api/v1/worktrees/{id}/relocate",
            post(repos::relocate_worktree),
        )
        .route("/api/v1/worktrees/{id}/status", get(repos::worktree_status))
        .route("/api/v1/worktrees/{id}/diff", get(repos::worktree_diff))
        .route(
            "/api/v1/worktrees/{id}/history",
            get(repos::worktree_history),
        )
        .route(
            "/api/v1/repositories/{id}/branches",
            get(repos::list_branches).post(repos::create_branch),
        )
        .route(
            "/api/v1/repositories/{id}/commits/{revision}",
            get(repos::commit_details),
        )
        .route("/api/v1/repositories/{id}/compare", get(repos::compare))
        .route("/api/v1/git/operations/{id}", get(repos::get_operation))
        .route("/api/v1/fs/directories", get(api::list_directories))
        .route("/ws/v1/sessions/{id}", get(ws::session_socket))
        .route("/ws/v1/events", get(ws::events_socket))
        .route(
            "/api/v1/integration-tokens",
            get(integrations::list_tokens).post(integrations::create_token),
        )
        .route(
            "/api/v1/integration-tokens/{id}",
            delete(integrations::delete_token),
        )
        .route(
            "/api/v1/integration-tokens/{id}/revoke",
            post(integrations::revoke_token),
        )
        .route("/api/v1/integration-scopes", get(integrations::list_scopes))
        .route(
            "/api/v1/integrations",
            get(integrations::list_integrations).post(integrations::register_integration),
        )
        .route(
            "/api/v1/integrations/{id}",
            get(integrations::get_integration).delete(integrations::remove_integration),
        )
        .route(
            "/api/v1/integrations/{id}/enable",
            post(integrations::enable_integration),
        )
        .route(
            "/api/v1/integrations/{id}/disable",
            post(integrations::disable_integration),
        )
        .route(
            "/api/v1/agents/{id}/export",
            get(integrations::export_profile).post(integrations::export_profile_custom),
        )
        .route(
            "/api/v1/agents/{id}/verify",
            post(integrations::verify_profile),
        )
        .route(
            "/api/v1/agents/import/preview",
            post(integrations::preview_import),
        )
        .route("/api/v1/agents/import", post(integrations::import_profile))
        .route(
            "/api/v1/sessions/{id}/agent",
            get(integrations::session_agent),
        )
        .merge(integrations::router())
        .fallback(assets::serve)
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(middleware::from_fn_with_state(Arc::clone(&app), guard))
        .with_state(app)
}

async fn guard(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let port = app.port;
    if request.uri().path().starts_with("/api/integrations/") {
        let response = integration_guard(&app, request, next).await;
        return with_security_headers(response, port);
    }
    let (parts, body) = request.into_parts();
    let Ok(body) = axum::body::to_bytes(body, MAX_BODY).await else {
        return with_security_headers(
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                format!(
                    "the request body is larger than {} KiB or was not received completely",
                    MAX_BODY / 1024
                ),
            )
            .into_response(),
            port,
        );
    };
    let mut request = Request::from_parts(parts, Body::from(body));
    let headers = request.headers();
    if !host_allowed(headers, port) {
        return with_security_headers(
            ApiError::forbidden("requests must be addressed to the loopback interface")
                .into_response(),
            port,
        );
    }
    if let Some(origin) = headers.get(ORIGIN)
        && !origin
            .to_str()
            .is_ok_and(|origin| origin_allowed(origin, port))
    {
        return with_security_headers(
            ApiError::forbidden("cross-origin requests are not allowed").into_response(),
            port,
        );
    }
    let path = request.uri().path();
    let api = path.starts_with("/api/");
    let protected = (api && !PUBLIC_API.contains(&path)) || path.starts_with("/ws/");
    if protected {
        let token = request_token(headers).map(str::to_owned);
        let principal = match token {
            Some(token) => app.auth.authorize(&token).await,
            None => None,
        };
        match principal {
            Some(principal) => {
                request.extensions_mut().insert(principal);
            }
            None => {
                return with_security_headers(ApiError::unauthorized().into_response(), port);
            }
        }
    }
    let mut response = next.run(request).await;
    if api {
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    with_security_headers(response, port)
}

// Browsers add Sec-Fetch-Site and Sec-Fetch-Dest to every request, and
// Origin to cross-origin ones. Sec-Fetch-Mode alone is not a sign of a
// browser: the fetch of Node.js sends `Sec-Fetch-Mode: cors` by itself.
const BROWSER_HEADERS: &[&str] = &[
    "origin",
    "sec-fetch-site",
    "sec-fetch-dest",
    "sec-fetch-user",
];

// The integration API is for local programs, not web pages: a request a
// browser sends is refused, whatever it carries. Only Bearer tokens are
// read, never cookies or query strings.
async fn integration_guard(app: &App, request: Request, next: Next) -> Response {
    let port = app.port;
    let headers = request.headers();
    if !host_allowed(headers, port) {
        return ApiError::forbidden("requests must be addressed to the loopback interface")
            .into_response();
    }
    if BROWSER_HEADERS
        .iter()
        .any(|name| headers.contains_key(*name))
    {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "browser_requests_refused",
            "the integration API answers local programs, not web pages",
        )
        .into_response();
    }
    let class = if request.method() == axum::http::Method::POST {
        integrations::limits::Class::Ingest
    } else {
        integrations::limits::Class::Read
    };
    let limit = if class == integrations::limits::Class::Ingest {
        integrations::MAX_INGEST_BYTES
    } else {
        4 * 1024
    };
    // The body is read before any refusal, so a refused request still gets
    // its answer: closing a connection with a body left unread resets it.
    let (parts, body) = request.into_parts();
    let body = match tokio::time::timeout(
        integrations::REQUEST_TIMEOUT,
        axum::body::to_bytes(body, limit),
    )
    .await
    {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => {
            return ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "payload_too_large",
                format!("the request body is larger than {} KiB", limit / 1024),
            )
            .into_response();
        }
        Err(_) => {
            return ApiError::new(
                StatusCode::REQUEST_TIMEOUT,
                "timeout",
                "the request body took too long to arrive",
            )
            .into_response();
        }
    };
    let mut request = Request::from_parts(parts, Body::from(body));
    let headers = request.headers();
    let Some(token) = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(|token| token.trim().to_owned())
    else {
        return ApiError::new(
            StatusCode::UNAUTHORIZED,
            "missing_token",
            "send an integration token as Authorization: Bearer <token>",
        )
        .into_response();
    };
    let caller = if token.starts_with("abt_") || token.starts_with("aba_") {
        match app.integrations.authenticate(&token) {
            Ok(caller) => caller,
            Err(error) => return error.into_response(),
        }
    } else {
        match app.auth.authorize(&token).await {
            Some(Principal::Cli) => Caller::Owner,
            Some(Principal::Browser(_)) => {
                return ApiError::new(
                    StatusCode::FORBIDDEN,
                    "browser_session_refused",
                    "a browser session cannot use the integration API; create an integration token",
                )
                .into_response();
            }
            None => {
                return ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    "invalid_token",
                    "the token is not valid",
                )
                .into_response();
            }
        }
    };
    let admitted = match app.integrations.limits.admit(&caller.key(), class) {
        Ok(admitted) => admitted,
        Err(error) => return error.into_response(),
    };
    request.extensions_mut().insert(caller);
    let response =
        match tokio::time::timeout(integrations::REQUEST_TIMEOUT, next.run(request)).await {
            Ok(response) => response,
            Err(_) => ApiError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "timeout",
                "the request took too long",
            )
            .into_response(),
        };
    drop(admitted);
    let mut response = response;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn with_security_headers(mut response: Response, port: u16) -> Response {
    let headers = response.headers_mut();
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data:; font-src 'self' data:; \
         connect-src 'self' ws://127.0.0.1:{port} ws://localhost:{port}; \
         manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    if let Ok(value) = HeaderValue::from_str(&csp) {
        headers.insert(CONTENT_SECURITY_POLICY, value);
    }
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(
        HeaderName::from_static("cross-origin-opener-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=(), usb=()"),
    );
    response
}

pub fn host_allowed(headers: &HeaderMap, port: u16) -> bool {
    let Some(host) = headers.get(HOST).and_then(|value| value.to_str().ok()) else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    LOOPBACK_NAMES
        .iter()
        .any(|name| host == format!("{name}:{port}") || (port == 80 && host == *name))
}

pub fn origin_allowed(origin: &str, port: u16) -> bool {
    let origin = origin.to_ascii_lowercase();
    LOOPBACK_NAMES.iter().any(|name| {
        origin == format!("http://{name}:{port}")
            || (port == 80 && origin == format!("http://{name}"))
    })
}

fn request_token(headers: &HeaderMap) -> Option<&str> {
    if let Some(token) = headers
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
    {
        return Some(token.trim());
    }
    headers
        .get_all(SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .find_map(|protocol| protocol.strip_prefix("auth."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.append(*name, HeaderValue::from_str(value).unwrap());
        }
        map
    }

    #[test]
    fn only_loopback_hosts_on_our_port_are_accepted() {
        for host in [
            "127.0.0.1:7432",
            "localhost:7432",
            "LOCALHOST:7432",
            "[::1]:7432",
        ] {
            assert!(host_allowed(&headers(&[("host", host)]), 7432), "{host}");
        }
        for host in [
            "evil.example:7432",
            "127.0.0.1:8080",
            "localhost",
            "127.0.0.1.nip.io:7432",
            "localhost.evil.example:7432",
        ] {
            assert!(!host_allowed(&headers(&[("host", host)]), 7432), "{host}");
        }
        assert!(!host_allowed(&HeaderMap::new(), 7432));
    }

    #[test]
    fn only_our_origin_is_accepted() {
        assert!(origin_allowed("http://localhost:7432", 7432));
        assert!(origin_allowed("http://127.0.0.1:7432", 7432));
        assert!(!origin_allowed("https://localhost:7432", 7432));
        assert!(!origin_allowed("http://localhost:3000", 7432));
        assert!(!origin_allowed("null", 7432));
        assert!(!origin_allowed("http://evil.example", 7432));
    }

    #[test]
    fn tokens_come_from_bearer_or_websocket_protocol() {
        assert_eq!(
            request_token(&headers(&[("authorization", "Bearer abc")])),
            Some("abc")
        );
        assert_eq!(
            request_token(&headers(&[(
                "sec-websocket-protocol",
                "agent-bridge.v1, auth.def"
            )])),
            Some("def")
        );
        assert_eq!(
            request_token(&headers(&[("authorization", "Basic x")])),
            None
        );
    }
}
