//! Reads Agent Bridge through the Rust SDK and prints what it saw as JSON.
//! Takes AGENT_BRIDGE_URL and AGENT_BRIDGE_TOKEN from the environment.

use std::process::ExitCode;

use agent_bridge_sdk::{Client, Cursor, EventFilter, SessionFilter, StreamItem};

fn main() -> ExitCode {
    match run() {
        Ok(summary) => {
            println!("{summary}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<serde_json::Value, agent_bridge_sdk::Error> {
    let client = Client::from_environment()?;
    let info = client.check_compatible()?;
    let sessions = client.sessions(&SessionFilter::default())?;
    let page = client.events(&EventFilter::default(), Cursor::Latest, Some(10))?;
    let mut subscription = client.subscribe(&EventFilter::default(), None)?;
    let ready = matches!(subscription.next_item()?, Some(StreamItem::Ready { .. }));
    let refused = match client.projects() {
        Err(agent_bridge_sdk::Error::Forbidden { code, .. }) => code,
        other => format!("{other:?}"),
    };
    Ok(serde_json::json!({
        "sdk": "rust",
        "product_version": info.product_version,
        "api_version": info.api_version,
        "sessions": sessions.iter().map(|session| session.name.clone()).collect::<Vec<_>>(),
        "events": page.events.len(),
        "ready": ready,
        "projects": refused,
    }))
}
