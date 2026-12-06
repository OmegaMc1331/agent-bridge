use std::path::{Path, PathBuf};
use std::sync::Arc;

use bridge_core::model::Session;
use bridge_core::supervision::ExecutionId;
use bridge_pty::SpawnSpec;
use bridge_storage::Database;

use super::Integrations;
use super::adapters::{self, Credential, Launch, Run};

/// What a run gets from its adapter: arguments and variables added when it
/// starts, and the credential they carry. None of it is saved.
pub struct Binding {
    pub credential: Arc<Credential>,
    args: Vec<String>,
    env: Vec<(String, String)>,
}

impl Binding {
    pub fn apply(&self, spec: &mut SpawnSpec) {
        let mut args = self.args.clone();
        args.append(&mut spec.args);
        spec.args = args;
        for (name, value) in &self.env {
            spec.env_set.retain(|(existing, _)| existing != name);
            spec.env_remove.retain(|existing| existing != name);
            spec.env_set.push((name.clone(), value.clone()));
        }
    }
}

fn program_stem(command: &str) -> String {
    Path::new(command)
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn current_program() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("agent-bridge"))
}

/// Prepares the adapter of a run, when the session's profile names an
/// enabled one. Anything that does not fit leaves the run without an adapter
/// rather than failing it.
pub async fn prepare(
    integrations: &Integrations,
    database: &Database,
    data: &Path,
    port: u16,
    session: &Session,
    execution_id: ExecutionId,
) -> Option<Binding> {
    let launch_configuration = &session.launch_configuration;
    let profile_id = launch_configuration.profile_id.as_ref()?;
    let profile = database.get_profile(profile_id).await.ok()??;
    let adapter = profile.adapter?;
    if !integrations.registry.enabled(&adapter) {
        return None;
    }
    let launch = match adapters::built_in(&adapter) {
        Some(built_in) => {
            let program = program_stem(&launch_configuration.command);
            if !built_in.programs.contains(&program.as_str()) {
                tracing::warn!(session = %session.id, adapter, "the profile does not run the agent of its adapter; started without it");
                return None;
            }
            match built_in.launch(data, &current_program()) {
                Ok(launch) => launch,
                Err(message) => {
                    tracing::warn!(session = %session.id, adapter, %message, "started without its adapter");
                    return None;
                }
            }
        }
        None if integrations.registry.is_adapter(&adapter) => Launch::default(),
        None => return None,
    };
    if let Some((name, _)) = launch
        .env
        .iter()
        .find(|(name, _)| launch_configuration.env.contains_key(name))
    {
        tracing::warn!(session = %session.id, adapter, variable = %name, "the profile sets a variable the adapter needs; started without the adapter");
        return None;
    }
    let (credential, token) = match integrations.adapters.issue(Run {
        adapter: adapter.clone(),
        session_id: session.id,
        execution_id,
        project_id: session.project_id,
        repository_id: session.repository_id,
        worktree_id: session.worktree_id,
        session_name: session.name.clone(),
    }) {
        Ok(issued) => issued,
        Err(error) => {
            tracing::warn!(session = %session.id, %error, "could not make an adapter credential");
            return None;
        }
    };
    let mut env = vec![
        (
            "AGENT_BRIDGE_URL".to_owned(),
            format!("http://127.0.0.1:{port}"),
        ),
        ("AGENT_BRIDGE_ADAPTER".to_owned(), adapter),
        (
            "AGENT_BRIDGE_EXECUTION_ID".to_owned(),
            execution_id.to_string(),
        ),
        ("AGENT_BRIDGE_ADAPTER_TOKEN".to_owned(), token),
    ];
    env.extend(launch.env);
    Some(Binding {
        credential,
        args: launch.args,
        env,
    })
}
