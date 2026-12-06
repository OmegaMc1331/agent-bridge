#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    files: { type: "string", default: "2000" },
    every: { type: "string", default: "250" },
    port: { type: "string" },
    token: { type: "string" },
  },
});
const repo = positionals[0];
if (!repo) {
  console.error("usage: git-load.mjs <repository> [--files N] [--every MS] [--port P --token T]");
  process.exit(2);
}
const realRepo = realpathSync.native(repo);
const EVERY = Number(options.every);
const FILES = Number(options.files);
const identity = [
  "-c",
  "user.name=Agent Bridge Measurements",
  "-c",
  "user.email=measure@agent-bridge.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.autocrlf=false",
];
const git = (...args) =>
  execFileSync("git", [...identity, "-C", repo, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

for (let index = 0; index < FILES; index++) {
  const dir = join(repo, "src", `part-${index % 50}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `file-${index}.txt`), `line ${index}\n`.repeat(20));
}
git("add", "-A");
git("commit", "--quiet", "-m", "Add the files an agent works on");

const summary = { steps: 0, commits: 0, statusReads: 0, interfaceReads: 0, interfaceReadFailures: 0 };
let running = true;
process.stdin.on("end", () => {
  running = false;
});
process.stdin.resume();

function follow() {
  if (!options.port || !options.token) return;
  const base = `http://127.0.0.1:${options.port}`;
  const socket = new WebSocket(`ws://127.0.0.1:${options.port}/ws/v1/events`, [
    "agent-bridge.v1",
    `auth.${options.token}`,
  ]);
  const pending = new Set();
  let reading = false;
  const drain = async () => {
    if (reading) return;
    reading = true;
    while (pending.size > 0 && running) {
      const [id] = pending;
      pending.delete(id);
      const response = await fetch(`${base}/api/v1/worktrees/${id}/status`, {
        headers: { Authorization: `Bearer ${options.token}` },
      }).catch(() => null);
      if (response?.ok) summary.interfaceReads++;
      else summary.interfaceReadFailures++;
      await response?.arrayBuffer().catch(() => undefined);
    }
    reading = false;
  };
  socket.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    const message = JSON.parse(event.data);
    if (message.type !== "git_status_changed" || !message.worktree_id) return;
    pending.add(message.worktree_id);
    setTimeout(() => void drain(), 150);
  };
  const shown = [];
  const get = (path) =>
    fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${options.token}` } }).then((response) =>
      response.ok ? response.json() : null,
    );
  const same = (left, right) =>
    left.replaceAll("\\", "/").toLowerCase() === right.replaceAll("\\", "/").toLowerCase();
  void (async () => {
    const project = ((await get("/api/v1/projects")) ?? []).find((item) => same(item.path, realRepo));
    const list = project ? await get(`/api/v1/projects/${project.id}/worktrees`) : null;
    for (const worktree of list?.worktrees ?? []) {
      shown.push(worktree.id);
      pending.add(worktree.id);
    }
    void drain();
  })();
  const timer = setInterval(() => {
    for (const id of shown) pending.add(id);
    void drain();
  }, 30_000);
  return {
    close() {
      clearInterval(timer);
      socket.close();
    },
  };
}

const socket = follow();
console.log("READY");
while (running) {
  const step = ++summary.steps;
  const index = step % FILES;
  writeFileSync(join(repo, "src", `part-${index % 50}`, `file-${index}.txt`), `changed at step ${step}\n`);
  git("status", "--porcelain=v2");
  summary.statusReads++;
  if (step % 4 === 0) {
    git("add", "-A");
    git("commit", "--quiet", "-m", `Step ${step}`);
    summary.commits++;
  }
  await sleep(EVERY);
}
socket?.close();
console.log(JSON.stringify(summary));
