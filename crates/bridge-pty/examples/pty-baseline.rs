use std::io::Write;
use std::process::ExitCode;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use bridge_pty::{
    ProgramKind, PtyControl, PtySize, PtyWriter, ResolvedProgram, SpawnSpec, Spawned, spawn,
};

const SAMPLES: usize = 200;
const FLOOD_BYTES: usize = 32 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(60);

fn spec(args: &[&str]) -> SpawnSpec {
    SpawnSpec {
        program: ResolvedProgram {
            path: bridge_fixture::binary_path(),
            kind: ProgramKind::Native,
        },
        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        cwd: std::env::temp_dir(),
        env_set: vec![("TERM".into(), "xterm-256color".into())],
        env_remove: Vec::new(),
        size: PtySize {
            cols: 120,
            rows: 32,
        },
    }
}

struct Output {
    chunks: mpsc::Receiver<Vec<u8>>,
    pending: Vec<u8>,
    total: usize,
}

impl Output {
    fn wait_for(&mut self, needle: &[u8]) -> Result<(), String> {
        let deadline = Instant::now() + TIMEOUT;
        let mut searched = 0;
        loop {
            if let Some(position) = self.pending[searched..]
                .windows(needle.len())
                .position(|window| window == needle)
            {
                self.pending.drain(..searched + position + needle.len());
                return Ok(());
            }
            searched = self.pending.len().saturating_sub(needle.len() - 1);
            let remaining = deadline.saturating_duration_since(Instant::now());
            let chunk = self.chunks.recv_timeout(remaining).map_err(|_| {
                format!("timed out waiting for {}", String::from_utf8_lossy(needle))
            })?;
            self.total += chunk.len();
            self.pending.extend_from_slice(&chunk);
            if self.pending.len() > 1 << 20 {
                let dropped = self.pending.len() - 4096;
                self.pending.drain(..dropped);
                searched = searched.saturating_sub(dropped);
            }
        }
    }
}

fn start(args: &[&str]) -> Result<(PtyControl, PtyWriter, Output), String> {
    let Spawned {
        control,
        reader,
        writer,
        ..
    } = spawn(&spec(args)).map_err(|error| error.to_string())?;
    let (sender, chunks) = mpsc::channel();
    thread::spawn(move || {
        reader.run(|chunk| {
            let _ = sender.send(chunk.to_vec());
        });
    });
    Ok((
        control,
        writer,
        Output {
            chunks,
            pending: Vec::new(),
            total: 0,
        },
    ))
}

fn stop(control: &PtyControl) {
    control.hang_up();
    thread::sleep(Duration::from_millis(100));
    control.kill_tree();
    control.close();
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

fn echo_latency() -> Result<Vec<f64>, String> {
    let (control, mut writer, mut output) = start(&["lines"])?;
    output.wait_for(b"READY")?;
    let mut samples = Vec::with_capacity(SAMPLES);
    for index in 0..SAMPLES {
        let marker = format!("ping-{index:05}");
        let line = format!("{marker}\r");
        let started = Instant::now();
        writer
            .write_all(line.as_bytes())
            .and_then(|()| writer.flush())
            .map_err(|error| error.to_string())?;
        output.wait_for(format!("LINE {marker}").as_bytes())?;
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    stop(&control);
    samples.sort_by(f64::total_cmp);
    Ok(samples)
}

fn throughput() -> Result<(f64, usize), String> {
    let started = Instant::now();
    let (control, _writer, mut output) = start(&["flood", &FLOOD_BYTES.to_string()])?;
    output.wait_for(b"FLOOD DONE")?;
    let seconds = started.elapsed().as_secs_f64();
    stop(&control);
    Ok((seconds, output.total))
}

fn main() -> ExitCode {
    let report = echo_latency().and_then(|latency| Ok((latency, throughput()?)));
    match report {
        Ok((latency, (seconds, delivered))) => {
            let written = FLOOD_BYTES as f64 / (1024.0 * 1024.0);
            println!(
                "pty keystroke to echo ({SAMPLES} samples)  p50 {:.2} ms, p95 {:.2} ms, p99 {:.2} ms",
                percentile(&latency, 50.0),
                percentile(&latency, 95.0),
                percentile(&latency, 99.0)
            );
            println!(
                "pty output throughput                {:.1} MiB/s ({written:.0} MiB written in {seconds:.2} s, {:.1} MiB read)",
                written / seconds,
                delivered as f64 / (1024.0 * 1024.0)
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("pty-baseline: {error}");
            ExitCode::FAILURE
        }
    }
}
