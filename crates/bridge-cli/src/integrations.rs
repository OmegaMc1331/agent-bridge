//! Commands that read Agent Bridge through its integration API and manage
//! integration tokens, integrations and portable profiles. They use the
//! token of the running Agent Bridge's discovery file, readable only by the
//! user who runs it, so no secret is ever passed on the command line.

use std::io::{IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use agent_bridge_sdk::{
    Client, Cursor, Error as SdkError, Event, EventFilter, NotificationFilter, SessionFilter,
    StreamItem,
};
use bridge_daemon::{DaemonInfo, Paths};
use clap::{Args, Subcommand};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::launcher::{self, State};

pub const OK: u8 = 0;
pub const FAILED: u8 = 1;
pub const NOT_RUNNING: u8 = 3;
pub const NOT_FOUND: u8 = 4;
pub const REFUSED: u8 = 5;

/// A failure with the exit code it maps to.
#[derive(Debug)]
pub struct Failure {
    pub code: u8,
    pub message: String,
}

impl Failure {
    fn new(code: u8, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<SdkError> for Failure {
    fn from(error: SdkError) -> Self {
        let code = match &error {
            SdkError::NotFound { .. } => NOT_FOUND,
            SdkError::Unauthorized { .. }
            | SdkError::Forbidden { .. }
            | SdkError::RateLimited { .. }
            | SdkError::Rejected { .. } => REFUSED,
            SdkError::Unavailable(_) => NOT_RUNNING,
            _ => FAILED,
        };
        Self::new(code, error.to_string())
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        Self::new(FAILED, format!("{error:#}"))
    }
}

type Outcome = Result<(), Failure>;

#[derive(Args, Clone, Copy, Default)]
pub struct Output {
    #[arg(long, help = "Print JSON instead of text")]
    pub json: bool,
}

#[derive(Subcommand)]
pub enum ProjectsCommand {
    #[command(about = "List projects")]
    List(Output),
}

#[derive(Subcommand)]
pub enum SessionsCommand {
    #[command(about = "List sessions with their process, terminal and agent state")]
    List(SessionsList),
    #[command(about = "Show one session")]
    Show {
        id: Uuid,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Args)]
pub struct SessionsList {
    #[arg(long, help = "Only sessions of this project")]
    project: Option<Uuid>,
    #[arg(long, help = "Only sessions in this working tree")]
    worktree: Option<Uuid>,
    #[arg(long, help = "Only sessions in this state, such as running or exited")]
    status: Option<String>,
    #[command(flatten)]
    output: Output,
}

#[derive(Subcommand)]
pub enum WorktreesCommand {
    #[command(about = "List working trees")]
    List {
        #[arg(long, help = "Only working trees of this project")]
        project: Option<Uuid>,
        #[command(flatten)]
        output: Output,
    },
    #[command(about = "Show the branch and change counts of a working tree")]
    Status {
        id: Uuid,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Args, Clone)]
pub struct EventFilters {
    #[arg(long, help = "Only events of this project")]
    project: Option<Uuid>,
    #[arg(long, help = "Only events of this session")]
    session: Option<Uuid>,
    #[arg(long, help = "Only events of this working tree")]
    worktree: Option<Uuid>,
    #[arg(
        long,
        value_delimiter = ',',
        help = "Only these categories, such as process,agent"
    )]
    category: Vec<String>,
    #[arg(
        long,
        value_delimiter = ',',
        help = "Only these severities: info, warning, error"
    )]
    severity: Vec<String>,
    #[arg(
        long,
        value_delimiter = ',',
        help = "Only these kinds, such as session_exited"
    )]
    kind: Vec<String>,
}

impl EventFilters {
    fn filter(&self) -> EventFilter {
        EventFilter {
            project_id: self.project,
            worktree_id: self.worktree,
            session_id: self.session,
            execution_id: None,
            categories: self.category.clone(),
            severities: self.severity.clone(),
            kinds: self.kind.clone(),
        }
    }
}

#[derive(Subcommand)]
pub enum EventsCommand {
    #[command(about = "List supervision events, newest first")]
    List {
        #[command(flatten)]
        filters: EventFilters,
        #[arg(long, default_value_t = 50, help = "How many events, at most 500")]
        limit: usize,
        #[arg(long, value_name = "EVENT_ID", help = "Events older than this one")]
        before: Option<Uuid>,
        #[arg(
            long,
            value_name = "EVENT_ID",
            conflicts_with = "before",
            help = "Events newer than this one, oldest first"
        )]
        after: Option<Uuid>,
        #[command(flatten)]
        output: Output,
    },
    #[command(about = "Follow supervision events as they happen; stop with Ctrl+C")]
    Watch {
        #[command(flatten)]
        filters: EventFilters,
        #[arg(
            long,
            value_name = "EVENT_ID",
            help = "Start after this event instead of now"
        )]
        after: Option<Uuid>,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Subcommand)]
pub enum NotificationsCommand {
    #[command(about = "List notifications, newest first")]
    List {
        #[arg(long, help = "Only unread notifications")]
        unread: bool,
        #[arg(
            long,
            default_value_t = 50,
            help = "How many notifications, at most 200"
        )]
        limit: usize,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Subcommand)]
pub enum TokenCommand {
    #[command(about = "Create an integration token; its secret is shown once")]
    Create(TokenCreate),
    #[command(about = "List integration tokens")]
    List(Output),
    #[command(about = "List the permissions a token can be given")]
    Scopes(Output),
    #[command(about = "Revoke an integration token; programs using it lose access at once")]
    Revoke {
        id: String,
        #[arg(long, help = "Do not ask for confirmation")]
        yes: bool,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Args)]
pub struct TokenCreate {
    #[arg(long, help = "A name that says which program uses the token")]
    name: String,
    #[arg(
        long = "scope",
        required = true,
        value_delimiter = ',',
        help = "Permissions, such as sessions:read,events:read (see `agent-bridge token scopes`)"
    )]
    scopes: Vec<String>,
    #[arg(
        long = "project",
        value_delimiter = ',',
        help = "Limit the token to these projects"
    )]
    projects: Vec<Uuid>,
    #[arg(long, conflicts_with_all = ["projects", "worktree"], help = "Limit the token to this session")]
    session: Option<Uuid>,
    #[arg(
        long,
        conflicts_with = "projects",
        help = "Limit the token to this working tree"
    )]
    worktree: Option<Uuid>,
    #[arg(
        long,
        default_value_t = 90,
        help = "Days until the token expires (1 to 365)"
    )]
    expires_in_days: u32,
    #[arg(
        long,
        conflicts_with = "expires_in_days",
        help = "The token never expires"
    )]
    no_expiry: bool,
    #[command(flatten)]
    output: Output,
}

#[derive(Subcommand)]
pub enum IntegrationsCommand {
    #[command(about = "List adapters and registered integrations")]
    List(Output),
    #[command(about = "Show what an integration reports, receives, sends and changes")]
    Inspect {
        id: String,
        #[command(flatten)]
        output: Output,
    },
    #[command(about = "Turn an integration on after reviewing what it changes")]
    Enable {
        id: String,
        #[arg(long, help = "Do not ask for confirmation")]
        yes: bool,
        #[command(flatten)]
        output: Output,
    },
    #[command(about = "Turn an integration off and remove what Agent Bridge wrote for it")]
    Disable {
        id: String,
        #[command(flatten)]
        output: Output,
    },
    #[command(
        about = "Register an adapter or integration from its manifest file; it starts turned off"
    )]
    Add {
        manifest: PathBuf,
        #[command(flatten)]
        output: Output,
    },
    #[command(about = "Remove a registered adapter or integration")]
    Remove {
        id: String,
        #[arg(long, help = "Do not ask for confirmation")]
        yes: bool,
        #[command(flatten)]
        output: Output,
    },
}

#[derive(Subcommand)]
pub enum ProfilesCommand {
    #[command(
        about = "Write an agent profile to a file: the program, the variable names and the adapter, no argument and no value unless you pick them"
    )]
    Export {
        id: String,
        #[arg(
            long,
            short,
            help = "Write to this file instead of the standard output"
        )]
        output: Option<PathBuf>,
        #[arg(
            long,
            help = "Choose what to share beyond the program, the variable names and the adapter"
        )]
        custom: bool,
        #[arg(
            long = "arg",
            value_name = "NUMBER",
            requires = "custom",
            help = "Share this argument, counted from 1 (repeatable)"
        )]
        args: Vec<usize>,
        #[arg(
            long = "value",
            value_name = "NAME",
            requires = "custom",
            help = "Share the value of this variable (repeatable)"
        )]
        values: Vec<String>,
        #[arg(
            long = "omit",
            value_name = "NAME",
            requires = "custom",
            help = "Leave this variable out, name included (repeatable)"
        )]
        omit: Vec<String>,
        #[arg(
            long,
            requires = "custom",
            help = "Share the program with its folder rather than its file name"
        )]
        program_path: bool,
        #[arg(long, requires = "custom", help = "Leave the adapter out")]
        without_adapter: bool,
        #[arg(long, help = "Do not ask before writing a custom export")]
        yes: bool,
    },
    #[command(
        about = "Import an agent profile from a file; nothing runs, and it must be reviewed before use"
    )]
    Import {
        file: PathBuf,
        #[arg(long, help = "Do not ask for confirmation")]
        yes: bool,
        #[command(flatten)]
        output: Output,
    },
}

pub fn running() -> Result<DaemonInfo, Failure> {
    let paths = Paths::resolve()?;
    match launcher::probe(&paths)? {
        State::Running(info) => Ok(info),
        State::Stopped => Err(Failure::new(
            NOT_RUNNING,
            "Agent Bridge is not running; start it with `agent-bridge start`",
        )),
        State::Unresponsive(_) => Err(Failure::new(NOT_RUNNING, "Agent Bridge is not responding")),
    }
}

fn client(info: &DaemonInfo) -> Result<Client, Failure> {
    Ok(Client::new(
        &format!("http://127.0.0.1:{}", info.port),
        info.token.clone(),
    )?
    .with_timeout(Duration::from_secs(30)))
}

fn print_json(value: &impl serde::Serialize) {
    println!(
        "{}",
        serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_owned())
    );
}

fn time(ms: i64) -> String {
    let seconds = ms.div_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let rest = seconds.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

fn table(header: &[&str], rows: &[Vec<String>]) {
    let mut widths: Vec<usize> = header.iter().map(|title| title.chars().count()).collect();
    for row in rows {
        for (index, cell) in row.iter().enumerate() {
            widths[index] = widths[index].max(cell.chars().count());
        }
    }
    let line = |cells: Vec<String>| {
        let text: Vec<String> = cells
            .iter()
            .enumerate()
            .map(|(index, cell)| format!("{cell:<width$}", width = widths[index]))
            .collect();
        println!("{}", text.join("  ").trim_end());
    };
    line(header.iter().map(|title| (*title).to_owned()).collect());
    for row in rows {
        line(row.clone());
    }
}

pub fn projects(command: ProjectsCommand) -> Outcome {
    let ProjectsCommand::List(output) = command;
    let projects = client(&running()?)?.projects()?;
    if output.json {
        print_json(&projects);
    } else if projects.is_empty() {
        println!("No project.");
    } else {
        let rows: Vec<Vec<String>> = projects
            .iter()
            .map(|project| {
                vec![
                    project.id.to_string(),
                    project.name.clone(),
                    project.path.clone(),
                ]
            })
            .collect();
        table(&["ID", "NAME", "FOLDER"], &rows);
    }
    Ok(())
}

fn agent_text(session: &agent_bridge_sdk::Session) -> String {
    session.agent.as_ref().map_or_else(
        || "unknown".to_owned(),
        |agent| format!("{} ({}, {})", agent.state, agent.adapter, agent.freshness),
    )
}

pub fn sessions(command: SessionsCommand) -> Outcome {
    let client = client(&running()?)?;
    match command {
        SessionsCommand::List(list) => {
            let sessions = client.sessions(&SessionFilter {
                project_id: list.project,
                worktree_id: list.worktree,
                status: list.status,
            })?;
            if list.output.json {
                print_json(&sessions);
            } else if sessions.is_empty() {
                println!("No session.");
            } else {
                let rows: Vec<Vec<String>> = sessions
                    .iter()
                    .map(|session| {
                        vec![
                            session.id.to_string(),
                            session.name.clone(),
                            session.program.clone(),
                            session.status.clone(),
                            session.terminal.activity.clone(),
                            agent_text(session),
                        ]
                    })
                    .collect();
                table(
                    &[
                        "ID",
                        "NAME",
                        "PROGRAM",
                        "PROCESS",
                        "TERMINAL",
                        "AGENT (REPORTED)",
                    ],
                    &rows,
                );
            }
        }
        SessionsCommand::Show { id, output } => {
            let session = client.session(id)?;
            if output.json {
                print_json(&session);
            } else {
                println!("{} ({})", session.name, session.id);
                println!("  Program:  {}", session.program);
                println!("  Profile:  {}", session.profile_name);
                println!("  Process:  {}", session.status);
                println!(
                    "  Terminal: {}{}",
                    session.terminal.activity,
                    if session.terminal.unread {
                        ", unread output"
                    } else {
                        ""
                    }
                );
                println!("  Agent:    {}", agent_text(&session));
                if let Some(started) = session.started_at {
                    println!("  Started:  {}", time(started));
                }
                if let Some(ended) = session.ended_at {
                    println!("  Ended:    {}", time(ended));
                }
            }
        }
    }
    Ok(())
}

pub fn worktrees(command: WorktreesCommand) -> Outcome {
    let client = client(&running()?)?;
    match command {
        WorktreesCommand::List { project, output } => {
            let worktrees = client.worktrees(project)?;
            if output.json {
                print_json(&worktrees);
            } else if worktrees.is_empty() {
                println!("No working tree.");
            } else {
                let rows: Vec<Vec<String>> = worktrees
                    .iter()
                    .map(|worktree| {
                        vec![
                            worktree.id.to_string(),
                            worktree.name.clone(),
                            worktree.path.clone(),
                            if worktree.missing {
                                "missing".to_owned()
                            } else {
                                String::new()
                            },
                        ]
                    })
                    .collect();
                table(&["ID", "NAME", "FOLDER", ""], &rows);
            }
        }
        WorktreesCommand::Status { id, output } => {
            let status = client.worktree_status(id)?;
            if output.json {
                print_json(&status);
            } else {
                println!(
                    "Branch: {}",
                    status.branch.as_deref().unwrap_or(if status.detached {
                        "detached HEAD"
                    } else {
                        "none"
                    })
                );
                if let (Some(ahead), Some(behind)) = (status.ahead, status.behind) {
                    println!(
                        "Ahead {ahead}, behind {behind} of {}",
                        status.upstream.as_deref().unwrap_or("upstream")
                    );
                }
                println!(
                    "{} staged, {} unstaged, {} untracked, {} conflicted",
                    status.staged, status.unstaged, status.untracked, status.conflicted
                );
            }
        }
    }
    Ok(())
}

fn event_line(event: &Event) {
    println!(
        "{}  {}  {:<8} {:<26} {}{}",
        event.id,
        time(event.occurred_at),
        event.severity,
        event.kind,
        event
            .subject
            .as_deref()
            .map(|subject| format!("{subject}: "))
            .unwrap_or_default(),
        event.summary
    );
}

pub fn events(command: EventsCommand) -> Outcome {
    let client = client(&running()?)?;
    match command {
        EventsCommand::List {
            filters,
            limit,
            before,
            after,
            output,
        } => {
            let cursor = match (before, after) {
                (Some(before), _) => Cursor::Before(before),
                (None, Some(after)) => Cursor::After(after),
                (None, None) => Cursor::Latest,
            };
            let page = client.events(&filters.filter(), cursor, Some(limit.clamp(1, 500)))?;
            if output.json {
                print_json(&page);
            } else {
                for event in &page.events {
                    event_line(event);
                }
                let next = if after.is_some() {
                    page.after_id.map(|id| format!("--after {id}"))
                } else {
                    page.before_id.map(|id| format!("--before {id}"))
                };
                if let (true, Some(next)) = (page.more, next) {
                    println!("More events: run again with {next}");
                }
            }
        }
        EventsCommand::Watch {
            filters,
            after,
            output,
        } => {
            let mut subscription = client.subscribe(&filters.filter(), after)?;
            let mut failures = 0;
            loop {
                match subscription.next_item() {
                    Ok(Some(StreamItem::Event(event))) => {
                        failures = 0;
                        if output.json {
                            println!("{}", serde_json::to_string(&event).unwrap_or_default());
                        } else {
                            event_line(&event);
                        }
                        let _ = std::io::stdout().flush();
                    }
                    Ok(Some(StreamItem::ResyncRequired { reason })) => {
                        eprintln!("Some events may have been missed ({reason}).");
                    }
                    Ok(Some(StreamItem::TokenRevoked | StreamItem::TokenExpired)) => {
                        return Err(Failure::new(REFUSED, "access to the event stream ended"));
                    }
                    Ok(Some(StreamItem::TooSlow)) => {
                        eprintln!("The event stream was left unread for too long; resuming.");
                        if let Err(error) = subscription.reconnect() {
                            return Err(error.into());
                        }
                    }
                    Ok(Some(StreamItem::Shutdown) | None) => {
                        eprintln!("Agent Bridge stopped.");
                        return Ok(());
                    }
                    Ok(Some(StreamItem::Ready { .. })) => {}
                    Err(error) => {
                        failures += 1;
                        if failures > 5 {
                            return Err(error.into());
                        }
                        eprintln!("The event stream was interrupted ({error}); reconnecting.");
                        std::thread::sleep(Duration::from_secs(failures));
                        if let Err(error) = subscription.reconnect() {
                            eprintln!("Could not reconnect: {error}");
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn notifications(command: NotificationsCommand) -> Outcome {
    let NotificationsCommand::List {
        unread,
        limit,
        output,
    } = command;
    let page = client(&running()?)?.notifications(&NotificationFilter {
        unread_only: unread,
        limit: Some(limit.clamp(1, 200)),
        ..NotificationFilter::default()
    })?;
    if output.json {
        print_json(&page);
    } else if page.items.is_empty() {
        println!("No notification.");
    } else {
        for notification in &page.items {
            println!(
                "{}  {:<8} {}{}  {}",
                time(notification.created_at),
                notification.severity,
                if notification.read_at.is_none() {
                    "* "
                } else {
                    ""
                },
                notification.title,
                notification.body
            );
        }
    }
    Ok(())
}

/// The internal API, for what only the owner may do.
fn admin(
    info: &DaemonInfo,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, Failure> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .into();
    let request = ureq::http::Request::builder()
        .method(method)
        .uri(format!("http://127.0.0.1:{}{path}", info.port))
        .header("Authorization", format!("Bearer {}", info.token));
    let response = match body {
        Some(body) => agent.run(
            request
                .header("Content-Type", "application/json")
                .body(body.to_string())
                .map_err(|error| Failure::new(FAILED, error.to_string()))?,
        ),
        None => agent.run(
            request
                .body(())
                .map_err(|error| Failure::new(FAILED, error.to_string()))?,
        ),
    }
    .map_err(|error| Failure::new(NOT_RUNNING, format!("Agent Bridge did not answer: {error}")))?;
    let status = response.status().as_u16();
    let text = response.into_body().read_to_string().unwrap_or_default();
    let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(value);
    }
    let message = value["error"]["message"]
        .as_str()
        .unwrap_or("the request failed")
        .to_owned();
    let code = match status {
        404 => NOT_FOUND,
        400 | 401 | 403 | 409 | 422 | 429 => REFUSED,
        _ => FAILED,
    };
    Err(Failure::new(code, message))
}

fn confirm(question: &str, yes: bool) -> Result<(), Failure> {
    if yes {
        return Ok(());
    }
    if !std::io::stdin().is_terminal() {
        return Err(Failure::new(
            REFUSED,
            "confirmation needed: run again with --yes",
        ));
    }
    eprint!("{question} [y/N] ");
    let _ = std::io::stderr().flush();
    let mut answer = String::new();
    std::io::stdin()
        .read_line(&mut answer)
        .map_err(|error| Failure::new(FAILED, error.to_string()))?;
    if matches!(answer.trim(), "y" | "Y" | "yes" | "Yes") {
        Ok(())
    } else {
        Err(Failure::new(REFUSED, "cancelled"))
    }
}

fn token_rows(tokens: &[Value]) -> Vec<Vec<String>> {
    tokens
        .iter()
        .map(|token| {
            let text = |key: &str| token[key].as_str().unwrap_or_default().to_owned();
            let scopes: Vec<&str> = token["scopes"]
                .as_array()
                .map(|scopes| scopes.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            vec![
                text("id"),
                text("name"),
                text("state"),
                scopes.join(","),
                token["resources"]["kind"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
                token["expires_at"]
                    .as_i64()
                    .map_or_else(|| "never".to_owned(), time),
                token["last_used_at"]
                    .as_i64()
                    .map_or_else(|| "never".to_owned(), time),
            ]
        })
        .collect()
}

pub fn token(command: TokenCommand) -> Outcome {
    let info = running()?;
    match command {
        TokenCommand::Create(create) => {
            let resources = if let Some(session) = create.session {
                json!({"kind": "session", "id": session})
            } else if let Some(worktree) = create.worktree {
                json!({"kind": "worktree", "id": worktree})
            } else if !create.projects.is_empty() {
                json!({"kind": "projects", "ids": create.projects})
            } else {
                json!({"kind": "all"})
            };
            let body = json!({
                "name": create.name,
                "scopes": create.scopes,
                "resources": resources,
                "expires_in_days": if create.no_expiry { Value::Null } else { json!(create.expires_in_days) },
            });
            let created = admin(&info, "POST", "/api/v1/integration-tokens", Some(&body))?;
            if create.output.json {
                print_json(&created);
            } else {
                let secret = created["secret"].as_str().unwrap_or_default();
                println!(
                    "Created token {} ({}).",
                    created["token"]["id"].as_str().unwrap_or_default(),
                    created["token"]["name"].as_str().unwrap_or_default()
                );
                println!("Copy it now; Agent Bridge does not show it again:");
                println!();
                println!("{secret}");
                println!();
                println!(
                    "Programs send it as `Authorization: Bearer <token>` to http://127.0.0.1:{}/api/integrations/v1/.",
                    info.port
                );
            }
        }
        TokenCommand::List(output) => {
            let tokens = admin(&info, "GET", "/api/v1/integration-tokens", None)?;
            if output.json {
                print_json(&tokens);
            } else {
                let tokens = tokens.as_array().cloned().unwrap_or_default();
                if tokens.is_empty() {
                    println!("No integration token.");
                } else {
                    table(
                        &[
                            "ID",
                            "NAME",
                            "STATE",
                            "SCOPES",
                            "REACH",
                            "EXPIRES",
                            "LAST USED",
                        ],
                        &token_rows(&tokens),
                    );
                }
            }
        }
        TokenCommand::Scopes(output) => {
            let scopes = admin(&info, "GET", "/api/v1/integration-scopes", None)?;
            if output.json {
                print_json(&scopes);
            } else {
                let rows: Vec<Vec<String>> = scopes
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|scope| scope["grantable"] == true)
                    .map(|scope| {
                        ["scope", "description"]
                            .map(|key| scope[key].as_str().unwrap_or_default().to_owned())
                            .to_vec()
                    })
                    .collect();
                table(&["SCOPE", "ALLOWS"], &rows);
            }
        }
        TokenCommand::Revoke { id, yes, output } => {
            confirm(
                &format!("Revoke token {id}? Programs using it lose access at once."),
                yes,
            )?;
            let revoked = admin(
                &info,
                "POST",
                &format!("/api/v1/integration-tokens/{id}/revoke"),
                None,
            )?;
            if output.json {
                print_json(&revoked);
            } else {
                println!("Revoked token {id}.");
            }
        }
    }
    Ok(())
}

pub fn integrations(command: IntegrationsCommand) -> Outcome {
    let info = running()?;
    match command {
        IntegrationsCommand::List(output) => {
            let list = admin(&info, "GET", "/api/v1/integrations", None)?;
            if output.json {
                print_json(&list);
            } else {
                let rows: Vec<Vec<String>> = list
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .iter()
                    .map(|item| {
                        let text = |key: &str| item[key].as_str().unwrap_or_default().to_owned();
                        vec![
                            text("id"),
                            text("name"),
                            text("type"),
                            text("status"),
                            text("tested_versions"),
                        ]
                    })
                    .collect();
                table(&["ID", "NAME", "TYPE", "STATUS", "TESTED WITH"], &rows);
            }
        }
        IntegrationsCommand::Inspect { id, output } => {
            let detail = admin(&info, "GET", &format!("/api/v1/integrations/{id}"), None)?;
            if output.json {
                print_json(&detail);
            } else {
                describe(&detail);
            }
        }
        IntegrationsCommand::Enable { id, yes, output } => {
            let detail = admin(&info, "GET", &format!("/api/v1/integrations/{id}"), None)?;
            if !output.json || !yes {
                describe(&detail);
            }
            let conflicts = detail["conflicts"].as_array().cloned().unwrap_or_default();
            if !conflicts.is_empty() {
                return Err(Failure::new(REFUSED, "resolve the conflicts above first"));
            }
            confirm(&format!("Turn {id} on?"), yes)?;
            let enabled = admin(
                &info,
                "POST",
                &format!("/api/v1/integrations/{id}/enable"),
                Some(&json!({"confirm": true})),
            )?;
            if output.json {
                print_json(&enabled);
            } else {
                println!(
                    "{} is on. Choose it as the adapter of a profile to use it.",
                    enabled["name"].as_str().unwrap_or(&id)
                );
            }
        }
        IntegrationsCommand::Disable { id, output } => {
            let disabled = admin(
                &info,
                "POST",
                &format!("/api/v1/integrations/{id}/disable"),
                None,
            )?;
            if output.json {
                print_json(&disabled);
            } else {
                println!("{} is off.", disabled["name"].as_str().unwrap_or(&id));
                for file in disabled["removed_files"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                {
                    println!("  Removed {}", file.as_str().unwrap_or_default());
                }
                for file in disabled["kept_files"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                {
                    println!(
                        "  Kept {} (changed since Agent Bridge wrote it)",
                        file.as_str().unwrap_or_default()
                    );
                }
            }
        }
        IntegrationsCommand::Add { manifest, output } => {
            let manifest_value = read_json(&manifest, 64 * 1024, "a manifest")?;
            let registered = admin(&info, "POST", "/api/v1/integrations", Some(&manifest_value))?;
            if output.json {
                print_json(&registered);
            } else {
                let id = registered["id"].as_str().unwrap_or_default();
                println!(
                    "Registered {} ({id}), turned off. Review it with `agent-bridge integrations inspect {id}`, then turn it on with `agent-bridge integrations enable {id}`.",
                    registered["name"].as_str().unwrap_or(id)
                );
            }
        }
        IntegrationsCommand::Remove { id, yes, output } => {
            confirm(
                &format!("Remove {id}? Sessions using it stop reporting at once."),
                yes,
            )?;
            admin(&info, "DELETE", &format!("/api/v1/integrations/{id}"), None)?;
            if output.json {
                print_json(&json!({ "removed": id }));
            } else {
                println!("Removed {id}.");
            }
        }
    }
    Ok(())
}

fn read_json(path: &std::path::Path, limit: u64, what: &str) -> Result<Value, Failure> {
    let mut text = String::new();
    std::fs::File::open(path)
        .and_then(|handle| handle.take(limit + 1).read_to_string(&mut text))
        .map_err(|error| {
            Failure::new(
                FAILED,
                format!("could not read {}: {error}", path.display()),
            )
        })?;
    if text.len() as u64 > limit {
        return Err(Failure::new(
            REFUSED,
            format!("{} is too large for {what}", path.display()),
        ));
    }
    serde_json::from_str(&text).map_err(|error| {
        Failure::new(
            REFUSED,
            format!("{} is not {what}: {error}", path.display()),
        )
    })
}

fn describe(detail: &Value) {
    let text = |key: &str| detail[key].as_str().unwrap_or_default().to_owned();
    println!("{} ({}), {}", text("name"), text("id"), text("status"));
    if !text("description").is_empty() {
        println!("{}", text("description"));
    }
    if let Some(tested) = detail["tested_versions"].as_str() {
        println!("Tested with: {} {tested}", text("agent"));
    }
    let supported: Vec<&str> = detail["capability_matrix"]
        .as_array()
        .map(|matrix| {
            matrix
                .iter()
                .filter(|capability| capability["supported"] == true)
                .filter_map(|capability| capability["event"].as_str())
                .collect()
        })
        .unwrap_or_default();
    println!("Reports: {}", supported.join(", "));
    for (title, key) in [
        ("How it works", "mechanism"),
        ("What it receives", "data_received"),
        ("What it sends", "data_sent"),
        ("Turning it off", "disable_steps"),
    ] {
        if let Some(value) = detail[key].as_str() {
            println!("{title}: {value}");
        }
    }
    let changes = detail["changes"].as_array().cloned().unwrap_or_default();
    if !changes.is_empty() {
        println!("Turning it on:");
        for change in changes {
            println!("  - {}", change.as_str().unwrap_or_default());
        }
    }
    for conflict in detail["conflicts"].as_array().cloned().unwrap_or_default() {
        println!("Conflict: {}", conflict.as_str().unwrap_or_default());
    }
}

pub fn profiles(command: ProfilesCommand) -> Outcome {
    let info = running()?;
    match command {
        ProfilesCommand::Export {
            id,
            output,
            custom,
            args,
            values,
            omit,
            program_path,
            without_adapter,
            yes,
        } => {
            let path = format!("/api/v1/agents/{id}/export");
            let exported = if custom {
                let mut positions = Vec::new();
                for number in args {
                    positions.push(
                        number
                            .checked_sub(1)
                            .ok_or_else(|| Failure::new(FAILED, "arguments are counted from 1"))?,
                    );
                }
                let body = json!({
                    "mode": "custom",
                    "selection": {
                        "args": positions,
                        "values": values,
                        "omit": omit,
                        "program_path": program_path,
                        "without_adapter": without_adapter,
                    },
                });
                admin(&info, "POST", &path, Some(&body))?
            } else {
                admin(&info, "GET", &path, None)?
            };
            for warning in exported["warnings"].as_array().cloned().unwrap_or_default() {
                eprintln!("Note: {}", warning.as_str().unwrap_or_default());
            }
            let text = exported["text"].as_str().unwrap_or_default().to_owned();
            if custom {
                eprintln!("The file will hold exactly this:\n{text}");
                confirm(
                    "Anyone with this file can read what you chose to share. Write it?",
                    yes,
                )?;
            }
            match output {
                Some(path) => {
                    std::fs::write(&path, text).map_err(|error| {
                        Failure::new(
                            FAILED,
                            format!("could not write {}: {error}", path.display()),
                        )
                    })?;
                    eprintln!("Wrote {}", path.display());
                }
                None => print!("{text}"),
            }
        }
        ProfilesCommand::Import { file, yes, output } => {
            let profile = read_json(&file, 1024 * 1024, "a profile file")?;
            let body = json!({ "profile": profile });
            let preview = admin(&info, "POST", "/api/v1/agents/import/preview", Some(&body))?;
            if !output.json || !yes {
                println!(
                    "Name:      {}",
                    preview["name"].as_str().unwrap_or_default()
                );
                println!(
                    "Program:   {} ({})",
                    preview["program"].as_str().unwrap_or_default(),
                    preview["resolved_program"].as_str().unwrap_or("not found")
                );
                let args: Vec<&str> = preview["args"]
                    .as_array()
                    .map(|args| args.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                println!("Arguments: {}", args.join(" "));
                let names: Vec<&str> = preview["environment"]
                    .as_array()
                    .map(|names| names.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                println!("Variables: {}", names.join(", "));
                println!(
                    "Adapter:   {}",
                    preview["adapter"].as_str().unwrap_or("none")
                );
                for warning in preview["warnings"].as_array().cloned().unwrap_or_default() {
                    println!("Note: {}", warning.as_str().unwrap_or_default());
                }
            }
            confirm(
                "Import this profile? It stays unusable until you review it in Agent Bridge.",
                yes,
            )?;
            let imported = admin(&info, "POST", "/api/v1/agents/import", Some(&body))?;
            if output.json {
                print_json(&imported);
            } else {
                println!(
                    "Imported as {}. Review it in Settings → Agents before starting a session with it.",
                    imported["id"].as_str().unwrap_or_default()
                );
            }
        }
    }
    Ok(())
}

pub fn exit(outcome: Outcome) -> ExitCode {
    match outcome {
        Ok(()) => ExitCode::from(OK),
        Err(failure) => {
            eprintln!("error: {}", failure.message);
            ExitCode::from(failure.code)
        }
    }
}
