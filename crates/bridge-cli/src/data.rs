//! `agent-bridge data`: what the data folder holds, and the maintenance run while Agent Bridge is
//! stopped.

use std::io::IsTerminal;
use std::process::ExitCode;

use bridge_daemon::Paths;
use bridge_daemon::maintenance::{self, DataReport};
use clap::Subcommand;

#[derive(Subcommand)]
pub enum DataCommand {
    #[command(
        about = "Show what the data folder holds: the database, its unused space, backups, logs and adapter files"
    )]
    Info {
        #[arg(long, help = "Print the report as JSON")]
        json: bool,
    },
    #[command(
        about = "Rewrite the database without the space left by deleted data, while Agent Bridge is stopped",
        long_about = "Rewrite the database without the space left by deleted data, while Agent Bridge is stopped.\n\nDeleting a session or an event removes it from Agent Bridge, but SQLite can keep the old bytes in unused pages of the database file and in its write-ahead log. This copies the live data into a new file and empties the log, so they no longer hold what was deleted. Backups, logs and copies made by other programs are not changed. If it is interrupted, the database stays as it was."
    )]
    Compact {
        #[arg(short, long, help = "Do not ask for confirmation")]
        yes: bool,
    },
    #[command(
        about = "Delete one database backup made before an upgrade, named as `agent-bridge data info` lists it"
    )]
    RemoveBackup {
        #[arg(
            help = "The backup's file name, for example agent-bridge.db.schema-4.1765000000000.backup"
        )]
        name: String,
        #[arg(short, long, help = "Do not ask for confirmation")]
        yes: bool,
    },
}

pub fn run(command: DataCommand) -> anyhow::Result<ExitCode> {
    let paths = Paths::resolve()?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    match command {
        DataCommand::Info { json } => {
            let report = runtime.block_on(maintenance::report(&paths))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                print_report(&report);
            }
            Ok(ExitCode::SUCCESS)
        }
        DataCommand::Compact { yes } => {
            if !yes
                && !ask(
                    "Rewrite the database without the space left by deleted data? Agent Bridge cannot start until it is done.",
                    "agent-bridge data compact --yes",
                )?
            {
                println!("The database was not changed.");
                return Ok(ExitCode::FAILURE);
            }
            let done = runtime.block_on(maintenance::compact(&paths))?;
            println!(
                "Compacted the database: {} before, {} now ({} of unused pages removed).",
                bytes(done.bytes_before),
                bytes(done.bytes_after),
                bytes(done.free_bytes_before)
            );
            Ok(ExitCode::SUCCESS)
        }
        DataCommand::RemoveBackup { name, yes } => {
            let backup = maintenance::backups(&paths)?
                .into_iter()
                .find(|backup| backup.name == name)
                .ok_or_else(|| maintenance::MaintenanceError::NotABackup(name.clone()))?;
            if !yes
                && !ask(
                    &format!(
                        "Delete {} ({}, schema version {})? It cannot be restored afterwards.",
                        backup.name,
                        bytes(backup.bytes),
                        backup.schema_version
                    ),
                    &format!("agent-bridge data remove-backup {} --yes", backup.name),
                )?
            {
                println!("The backup was kept.");
                return Ok(ExitCode::FAILURE);
            }
            let removed = maintenance::remove_backup(&paths, &name)?;
            println!("Deleted {name} ({}).", bytes(removed));
            Ok(ExitCode::SUCCESS)
        }
    }
}

fn ask(question: &str, unattended: &str) -> anyhow::Result<bool> {
    if !std::io::stdin().is_terminal() {
        anyhow::bail!("confirmation needed; run `{unattended}` to go ahead without it");
    }
    super::confirm(&format!("{question} [y/N] "))
}

fn print_report(report: &DataReport) {
    println!("Data folder: {}", report.root);
    println!(
        "Agent Bridge is {}.",
        if report.running {
            "running"
        } else {
            "not running"
        }
    );
    match &report.database {
        Some(database) => {
            println!(
                "Database: {} ({}, write-ahead log {})",
                database.path,
                bytes(database.bytes),
                bytes(database.log_bytes)
            );
            if let Some(free) = database.free_bytes {
                println!(
                    "  unused pages: {}. Deleted data can remain there and in the free space of pages still in use; `agent-bridge data compact` removes both.",
                    bytes(free)
                );
            }
        }
        None => println!("Database: none yet"),
    }
    if report.backups.is_empty() {
        println!("Backups made before upgrades: none");
    } else {
        println!("Backups made before upgrades (each a full copy of the database at the time):");
        for backup in &report.backups {
            println!(
                "  {} ({}, schema version {})",
                backup.name,
                bytes(backup.bytes),
                backup.schema_version
            );
        }
    }
    println!(
        "Logs: {} file(s), {} (kept for 7 days)",
        report.logs.count,
        bytes(report.logs.bytes)
    );
    for adapter in &report.adapters {
        println!(
            "Adapter files, {}: {} file(s), {}",
            adapter.id,
            adapter.files.count,
            bytes(adapter.files.bytes)
        );
    }
}

#[expect(clippy::cast_precision_loss, reason = "a size shown to one decimal")]
fn bytes(count: u64) -> String {
    const UNITS: [&str; 4] = ["KB", "MB", "GB", "TB"];
    if count < 1000 {
        return format!("{count} bytes");
    }
    let mut value = count as f64 / 1000.0;
    let mut unit = 0;
    while value >= 1000.0 && unit < UNITS.len() - 1 {
        value /= 1000.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}
