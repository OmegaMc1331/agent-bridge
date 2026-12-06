use std::time::Duration;

use anyhow::{Context, bail};
use bridge_daemon::DaemonInfo;
use serde::Deserialize;
use serde::de::DeserializeOwned;

#[derive(Debug, Deserialize)]
pub struct Status {
    pub version: String,
    pub pid: u32,
    pub port: u16,
    pub url: String,
    pub started_at: i64,
    pub data_dir: String,
    pub log_dir: String,
    pub git: GitStatus,
    pub sessions: SessionCounts,
}

#[derive(Debug, Deserialize)]
pub struct GitStatus {
    pub available: bool,
    pub version: Option<String>,
    #[serde(default)]
    pub worktrees: Option<bool>,
    #[serde(default)]
    pub minimum_for_worktrees: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SessionCounts {
    pub active: usize,
    pub total: usize,
}

#[derive(Deserialize)]
struct LaunchCode {
    code: String,
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

fn request<T: DeserializeOwned>(
    info: &DaemonInfo,
    method: &str,
    path: &str,
    timeout: Duration,
) -> anyhow::Result<T> {
    let url = format!("{}{path}", info.api_base());
    let agent = agent(timeout);
    let authorization = format!("Bearer {}", info.token);
    let response = match method {
        "POST" => agent
            .post(&url)
            .header("Authorization", &authorization)
            .send_empty(),
        _ => agent
            .get(&url)
            .header("Authorization", &authorization)
            .call(),
    }
    .with_context(|| format!("could not reach Agent Bridge on port {}", info.port))?;
    let status = response.status();
    let body = response
        .into_body()
        .read_to_string()
        .context("could not read the daemon's response")?;
    if !status.is_success() {
        let message = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|value| value["error"]["message"].as_str().map(str::to_owned))
            .unwrap_or(body);
        bail!("the daemon answered {status}: {message}");
    }
    serde_json::from_str(&body).context("the daemon sent an unexpected response")
}

pub fn status(info: &DaemonInfo) -> anyhow::Result<Status> {
    request(info, "GET", "/api/v1/status", Duration::from_secs(5))
}

pub fn responds(info: &DaemonInfo) -> bool {
    request::<Status>(info, "GET", "/api/v1/status", Duration::from_secs(2))
        .is_ok_and(|status| status.port == info.port && status.pid == info.pid)
}

pub fn launch_code(info: &DaemonInfo) -> anyhow::Result<String> {
    request::<LaunchCode>(
        info,
        "POST",
        "/api/v1/auth/launch-code",
        Duration::from_secs(5),
    )
    .map(|launch| launch.code)
}

pub fn shutdown(info: &DaemonInfo) -> anyhow::Result<()> {
    request::<serde_json::Value>(info, "POST", "/api/v1/shutdown", Duration::from_secs(10))
        .map(drop)
}
