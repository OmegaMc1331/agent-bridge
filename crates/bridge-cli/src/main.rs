mod adapter;
mod client;
mod data;
mod integrations;
mod launcher;

use std::io::{self, BufRead, IsTerminal, Write};
use std::process::ExitCode;
use std::time::Duration;

use anyhow::Context;
use bridge_core::runtime::RuntimeConfig;
use bridge_daemon::{DEFAULT_PORT, DaemonError, DaemonInfo, Paths, ServeOptions, VERSION};
use clap::{Args, Parser, Subcommand};
use serde_json::json;

use crate::launcher::State;

const NOT_RUNNING: u8 = 3;
const PORT_HELP: &str =
    "Port for the local web interface [default: 7432, or AGENT_BRIDGE_PORT when set]";
const PORT_ENV: &str = "AGENT_BRIDGE_PORT";

#[derive(Parser)]
#[command(
    name = "agent-bridge",
    bin_name = "agent-bridge",
    version,
    about = "One workspace. Independent agents.",
    long_about = "One workspace. Independent agents.\n\nAgent Bridge runs your command-line coding agents in real terminals and lets you work with all of them from one local web workspace.\n\nRun it without a command to start Agent Bridge in the background (when it is not already running) and open the workspace in your browser.",
    args_conflicts_with_subcommands = true,
    disable_help_subcommand = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    launch: LaunchArgs,
}

#[derive(Args, Clone, Copy)]
struct LaunchArgs {
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..), help = PORT_HELP)]
    port: Option<u16>,
    #[arg(
        long,
        help = "Run in this terminal instead of the background; stop with Ctrl+C"
    )]
    foreground: bool,
    #[arg(
        long,
        help = "Do not open a browser window; print a single-use sign-in link instead"
    )]
    no_browser: bool,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Start Agent Bridge without opening the browser")]
    Start(StartArgs),
    #[command(about = "Stop Agent Bridge and every agent session it is running")]
    Stop(StopArgs),
    #[command(about = "Show whether Agent Bridge is running")]
    Status(StatusArgs),
    #[command(about = "Open the workspace of the running Agent Bridge in your browser")]
    Open,
    #[command(hide = true)]
    Serve(ServeArgs),
    #[command(subcommand, about = "List projects")]
    Projects(integrations::ProjectsCommand),
    #[command(subcommand, about = "List and show sessions")]
    Sessions(integrations::SessionsCommand),
    #[command(subcommand, about = "List working trees and show their Git status")]
    Worktrees(integrations::WorktreesCommand),
    #[command(subcommand, about = "List or follow supervision events")]
    Events(integrations::EventsCommand),
    #[command(subcommand, about = "List notifications")]
    Notifications(integrations::NotificationsCommand),
    #[command(subcommand, about = "Create, list and revoke integration tokens")]
    Token(integrations::TokenCommand),
    #[command(subcommand, about = "List, inspect, turn on and turn off integrations")]
    Integrations(integrations::IntegrationsCommand),
    #[command(subcommand, about = "Export and import agent profiles")]
    Profiles(integrations::ProfilesCommand),
    #[command(
        subcommand,
        about = "Show what the data folder holds, compact the database, remove old backups"
    )]
    Data(data::DataCommand),
    #[command(subcommand, hide = true)]
    Adapter(AdapterCommand),
}

#[derive(Subcommand)]
enum AdapterCommand {
    /// Run by an agent's hooks; reads the hook input on standard input.
    Hook { adapter: String },
    /// Run by an agent's notify program; reads the JSON argument.
    Notify {
        adapter: String,
        payload: Option<String>,
    },
}

#[derive(Args, Clone, Copy)]
struct StartArgs {
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..), help = PORT_HELP)]
    port: Option<u16>,
    #[arg(
        long,
        help = "Run in this terminal instead of the background; stop with Ctrl+C"
    )]
    foreground: bool,
}

#[derive(Args, Clone, Copy)]
struct StopArgs {
    #[arg(
        short,
        long,
        help = "Do not ask for confirmation when agent sessions are running"
    )]
    yes: bool,
}

#[derive(Args, Clone, Copy)]
struct StatusArgs {
    #[arg(long, help = "Print the status as JSON")]
    json: bool,
}

#[derive(Args, Clone, Copy)]
struct ServeArgs {
    #[arg(long, default_value_t = DEFAULT_PORT)]
    port: u16,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let result = match cli.command {
        None => launch(
            cli.launch.port,
            cli.launch.foreground,
            !cli.launch.no_browser,
            true,
        ),
        Some(Command::Start(args)) => launch(args.port, args.foreground, false, false),
        Some(Command::Stop(args)) => stop(args),
        Some(Command::Status(args)) => status(args),
        Some(Command::Open) => open(),
        Some(Command::Serve(args)) => return serve(args),
        Some(Command::Projects(command)) => {
            return integrations::exit(integrations::projects(command));
        }
        Some(Command::Sessions(command)) => {
            return integrations::exit(integrations::sessions(command));
        }
        Some(Command::Worktrees(command)) => {
            return integrations::exit(integrations::worktrees(command));
        }
        Some(Command::Events(command)) => return integrations::exit(integrations::events(command)),
        Some(Command::Notifications(command)) => {
            return integrations::exit(integrations::notifications(command));
        }
        Some(Command::Token(command)) => return integrations::exit(integrations::token(command)),
        Some(Command::Integrations(command)) => {
            return integrations::exit(integrations::integrations(command));
        }
        Some(Command::Profiles(command)) => {
            return integrations::exit(integrations::profiles(command));
        }
        Some(Command::Data(command)) => data::run(command),
        // An agent waits for these: they always succeed and print nothing.
        Some(Command::Adapter(AdapterCommand::Hook { adapter })) => {
            adapter::end_by_the_deadline();
            adapter::hook(&adapter);
            return ExitCode::SUCCESS;
        }
        Some(Command::Adapter(AdapterCommand::Notify { adapter, payload })) => {
            adapter::end_by_the_deadline();
            adapter::notify(&adapter, payload.as_deref());
            return ExitCode::SUCCESS;
        }
    };
    match result {
        Ok(code) => code,
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn launch(
    port: Option<u16>,
    foreground: bool,
    browser: bool,
    sign_in: bool,
) -> anyhow::Result<ExitCode> {
    let port = requested_port(port, std::env::var(PORT_ENV).ok().as_deref())?;
    let paths = Paths::resolve()?;
    if foreground {
        return run_foreground(&paths, port.unwrap_or(DEFAULT_PORT), browser);
    }
    let (info, started) =
        launcher::ensure_running(&paths, port.unwrap_or(DEFAULT_PORT), port.is_some())?;
    if started {
        println!("Agent Bridge {} started at {}", info.version, info.url());
    } else {
        println!(
            "Agent Bridge {} is already running at {}",
            info.version,
            info.url()
        );
        warn_on_version_mismatch(&info);
    }
    if browser {
        open_in_browser(&info)?;
    } else if sign_in {
        print_sign_in_link(&info)?;
    } else {
        println!("Run `agent-bridge open` to open the workspace in your browser.");
    }
    Ok(ExitCode::SUCCESS)
}

fn requested_port(flag: Option<u16>, environment: Option<&str>) -> anyhow::Result<Option<u16>> {
    if flag.is_some() {
        return Ok(flag);
    }
    match environment.map(str::trim) {
        None | Some("") => Ok(None),
        Some(value) => match value.parse::<u16>() {
            Ok(port) if port > 0 => Ok(Some(port)),
            _ => {
                anyhow::bail!("{PORT_ENV} must be a port number between 1 and 65535, not {value:?}")
            }
        },
    }
}

fn run_foreground(paths: &Paths, port: u16, browser: bool) -> anyhow::Result<ExitCode> {
    match launcher::probe(paths)? {
        State::Stopped => {}
        State::Running(info) => anyhow::bail!(
            "Agent Bridge is already running at {} (process {}). Run `agent-bridge stop` first.",
            info.url(),
            info.pid
        ),
        State::Unresponsive(info) => return Err(launcher::unresponsive(paths, info.as_ref())),
    }
    let _logging = bridge_daemon::init_logging(paths, true)?;
    let runtime = runtime()?;
    let result = runtime.block_on(bridge_daemon::serve(
        ServeOptions {
            port,
            paths: paths.clone(),
            runtime: RuntimeConfig::default(),
        },
        move |ready| {
            let info = ready.info.clone();
            println!(
                "Agent Bridge {} is running at {}. Press Ctrl+C to stop it.",
                info.version,
                info.url()
            );
            std::thread::spawn(move || {
                let opened = if browser {
                    open_in_browser(&info)
                } else {
                    print_sign_in_link(&info)
                };
                if let Err(error) = opened {
                    eprintln!("error: {error:#}");
                }
            });
        },
    ));
    match result {
        Ok(()) => Ok(ExitCode::SUCCESS),
        Err(error) => match error.downcast_ref::<DaemonError>() {
            Some(DaemonError::PortInUse(port)) => anyhow::bail!(
                "port {port} is already in use by another program. Choose another one with `--port`."
            ),
            _ => Err(error),
        },
    }
}

fn stop(args: StopArgs) -> anyhow::Result<ExitCode> {
    let paths = Paths::resolve()?;
    let info = match launcher::probe(&paths)? {
        State::Stopped => {
            println!("Agent Bridge is not running.");
            return Ok(ExitCode::SUCCESS);
        }
        State::Unresponsive(info) => return Err(launcher::unresponsive(&paths, info.as_ref())),
        State::Running(info) => info,
    };
    let active = client::status(&info)?.sessions.active;
    if active > 0 && !args.yes {
        let sessions = agent_sessions(active);
        if !io::stdin().is_terminal() {
            anyhow::bail!(
                "{sessions} still running and would be stopped. Run `agent-bridge stop --yes` to stop them."
            );
        }
        if !confirm(&format!(
            "{sessions} still running. Stopping Agent Bridge ends {}. Continue? [y/N] ",
            if active == 1 { "it" } else { "them" }
        ))? {
            println!("Agent Bridge is still running.");
            return Ok(ExitCode::FAILURE);
        }
    }
    println!("Stopping Agent Bridge…");
    client::shutdown(&info)?;
    launcher::wait_until_stopped(&paths)?;
    println!("Agent Bridge stopped.");
    Ok(ExitCode::SUCCESS)
}

fn status(args: StatusArgs) -> anyhow::Result<ExitCode> {
    let paths = Paths::resolve()?;
    match launcher::probe(&paths)? {
        State::Stopped => {
            if args.json {
                println!("{}", json!({"running": false}));
            } else {
                println!("Agent Bridge is not running.");
            }
            Ok(ExitCode::from(NOT_RUNNING))
        }
        State::Unresponsive(info) => {
            if args.json {
                println!(
                    "{}",
                    json!({"running": true, "responding": false, "pid": info.as_ref().map(|info| info.pid)})
                );
                return Ok(ExitCode::FAILURE);
            }
            Err(launcher::unresponsive(&paths, info.as_ref()))
        }
        State::Running(info) => {
            let status = client::status(&info)?;
            if args.json {
                println!(
                    "{}",
                    json!({
                        "running": true,
                        "responding": true,
                        "version": status.version,
                        "pid": status.pid,
                        "port": status.port,
                        "url": status.url,
                        "started_at": status.started_at,
                        "data_dir": status.data_dir,
                        "log_dir": status.log_dir,
                        "git": {
                            "available": status.git.available,
                            "version": status.git.version,
                            "worktrees": status.git.worktrees,
                        },
                        "sessions": {"active": status.sessions.active, "total": status.sessions.total},
                    })
                );
                return Ok(ExitCode::SUCCESS);
            }
            let uptime = Duration::from_millis(
                u64::try_from(bridge_core::model::now_ms().saturating_sub(status.started_at))
                    .unwrap_or(0),
            );
            println!("Agent Bridge {} is running", status.version);
            println!("  URL       {}", status.url);
            println!("  Process   {}", status.pid);
            println!("  Uptime    {}", format_duration(uptime));
            println!(
                "  Sessions  {} active, {} total",
                status.sessions.active, status.sessions.total
            );
            println!(
                "  Git       {}",
                match (&status.git.available, &status.git.version) {
                    (true, Some(version)) =>
                        match (status.git.worktrees, &status.git.minimum_for_worktrees) {
                            (Some(false), Some(minimum)) =>
                                format!("{version} (working trees need {minimum} or later)"),
                            _ => version.clone(),
                        },
                    (true, None) => "available".to_owned(),
                    (false, _) => "not found in PATH".to_owned(),
                }
            );
            println!("  Data      {}", status.data_dir);
            println!("  Logs      {}", status.log_dir);
            warn_on_version_mismatch(&info);
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn open() -> anyhow::Result<ExitCode> {
    let paths = Paths::resolve()?;
    match launcher::probe(&paths)? {
        State::Stopped => {
            eprintln!(
                "Agent Bridge is not running. Run `agent-bridge` to start it and open the workspace."
            );
            Ok(ExitCode::from(NOT_RUNNING))
        }
        State::Unresponsive(info) => Err(launcher::unresponsive(&paths, info.as_ref())),
        State::Running(info) => {
            open_in_browser(&info)?;
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn serve(args: ServeArgs) -> ExitCode {
    let report = |line: &str| {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
    };
    let paths = match Paths::resolve() {
        Ok(paths) => paths,
        Err(error) => {
            report(&format!("ERROR failed {error:#}"));
            return ExitCode::FAILURE;
        }
    };
    let _logging = match bridge_daemon::init_logging(&paths, false) {
        Ok(guard) => guard,
        Err(error) => {
            report(&format!(
                "ERROR failed could not open the log directory: {error:#}"
            ));
            return ExitCode::FAILURE;
        }
    };
    let result = runtime().and_then(|runtime| {
        runtime.block_on(bridge_daemon::serve(
            ServeOptions {
                port: args.port,
                paths,
                runtime: RuntimeConfig::default(),
            },
            |ready| report(&format!("READY {}", ready.info.port)),
        ))
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let code = match error.downcast_ref::<DaemonError>() {
                Some(DaemonError::AlreadyRunning) => "already_running",
                Some(DaemonError::PortInUse(_)) => "port_in_use",
                None => "failed",
            };
            tracing::error!(
                error = format!("{error:#}"),
                "Agent Bridge stopped with an error"
            );
            report(&format!("ERROR {code} {error:#}"));
            ExitCode::FAILURE
        }
    }
}

fn runtime() -> anyhow::Result<tokio::runtime::Runtime> {
    let workers = std::thread::available_parallelism()
        .map(|count| count.get().min(4))
        .unwrap_or(2);
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .thread_name("agent-bridge")
        .enable_all()
        .build()
        .context("could not start the async runtime")
}

fn open_in_browser(info: &DaemonInfo) -> anyhow::Result<()> {
    let link = sign_in_link(info)?;
    match open::that_detached(&link) {
        Ok(()) => {
            println!("Opened {} in your browser.", info.url());
            Ok(())
        }
        Err(error) => {
            eprintln!("Could not open a browser: {error}");
            println!("Open this single-use link within 2 minutes to sign in:\n  {link}");
            Ok(())
        }
    }
}

fn print_sign_in_link(info: &DaemonInfo) -> anyhow::Result<()> {
    let link = sign_in_link(info)?;
    println!("Open this single-use link within 2 minutes to sign in:\n  {link}");
    Ok(())
}

fn sign_in_link(info: &DaemonInfo) -> anyhow::Result<String> {
    let code = client::launch_code(info)?;
    Ok(format!("{}/#launch={code}", info.url()))
}

fn warn_on_version_mismatch(info: &DaemonInfo) {
    if info.version != VERSION {
        eprintln!(
            "note: the running daemon is version {} but this agent-bridge is version {VERSION}. Run `agent-bridge stop` and start it again to switch.",
            info.version
        );
    }
}

fn confirm(question: &str) -> anyhow::Result<bool> {
    let mut stderr = io::stderr().lock();
    write!(stderr, "{question}")?;
    stderr.flush()?;
    let mut answer = String::new();
    io::stdin().lock().read_line(&mut answer)?;
    Ok(matches!(
        answer.trim().to_ascii_lowercase().as_str(),
        "y" | "yes"
    ))
}

fn agent_sessions(count: usize) -> String {
    if count == 1 {
        "1 agent session is".to_owned()
    } else {
        format!("{count} agent sessions are")
    }
}

fn format_duration(duration: Duration) -> String {
    let total = duration.as_secs();
    let (days, hours, minutes, seconds) = (
        total / 86_400,
        total / 3600 % 24,
        total / 60 % 60,
        total % 60,
    );
    match (days, hours, minutes) {
        (0, 0, 0) => format!("{seconds}s"),
        (0, 0, _) => format!("{minutes}m {seconds}s"),
        (0, _, _) => format!("{hours}h {minutes}m"),
        _ => format!("{days}d {hours}h"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn the_command_line_is_well_formed() {
        Cli::command().debug_assert();
    }

    #[test]
    fn ports_are_explicit_or_default() {
        let cli =
            Cli::try_parse_from(["agent-bridge", "--port", "8080", "--no-browser"]).expect("parse");
        assert_eq!(cli.launch.port, Some(8080));
        assert!(cli.launch.no_browser);
        assert!(Cli::try_parse_from(["agent-bridge", "--port", "0"]).is_err());
        assert!(Cli::try_parse_from(["agent-bridge", "--port", "8080", "stop"]).is_err());
        let cli = Cli::try_parse_from(["agent-bridge", "start", "--port", "9000"]).expect("parse");
        assert!(matches!(
            cli.command,
            Some(Command::Start(StartArgs {
                port: Some(9000),
                foreground: false
            }))
        ));
    }

    #[test]
    fn the_port_flag_wins_over_the_environment() {
        assert_eq!(
            requested_port(Some(9000), Some("8080")).expect("flag"),
            Some(9000)
        );
        assert_eq!(
            requested_port(None, Some(" 8080 ")).expect("env"),
            Some(8080)
        );
        assert_eq!(requested_port(None, Some("")).expect("empty"), None);
        assert_eq!(requested_port(None, None).expect("unset"), None);
        assert!(requested_port(None, Some("0")).is_err());
        assert!(requested_port(None, Some("http")).is_err());
        assert!(requested_port(None, Some("70000")).is_err());
    }

    #[test]
    fn durations_are_short_and_readable() {
        assert_eq!(format_duration(Duration::from_secs(5)), "5s");
        assert_eq!(format_duration(Duration::from_secs(125)), "2m 5s");
        assert_eq!(format_duration(Duration::from_secs(7_380)), "2h 3m");
        assert_eq!(format_duration(Duration::from_secs(90_000)), "1d 1h");
    }
}
