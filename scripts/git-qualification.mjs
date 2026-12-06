#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  createHarness,
  freePort,
  machine,
  mib,
  now,
  percentile,
  processSample,
  round,
  sleep,
} from "./harness.mjs";

const { values: options } = parseArgs({
  options: {
    files: { type: "string", default: "20000" },
    commits: { type: "string", default: "5000" },
    ahead: { type: "string", default: "300" },
    repeats: { type: "string", default: "5" },
    profile: { type: "string", default: "release" },
    only: { type: "string" },
    out: { type: "string" },
  },
});
const FILES = Number(options.files);
const COMMITS = Number(options.commits);
const AHEAD = Number(options.ahead);
const REPEATS = Number(options.repeats);
const MODIFIED = 500;
const UNTRACKED = 200;
const SMALL_FILES = 1000;
const BRANCHES = 1000;
const TREES = 20;
const SESSIONS = 10;
const windows = process.platform === "win32";
const identity = [
  "-c",
  "user.name=Agent Bridge Qualification",
  "-c",
  "user.email=qualification@agent-bridge.invalid",
  "-c",
  "init.defaultBranch=main",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.autocrlf=false",
];

const harness = createHarness("agent-bridge-git-", {
  profile: options.profile,
});

function git(cwd, args, input) {
  return execFileSync("git", [...identity, "-C", cwd, ...args], {
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function repository(path) {
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet"]);
  writeFileSync(join(path, "README.md"), "qualification\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  return path;
}

function same(left, right) {
  const clean = (path) => path.replaceAll("\\", "/").replace(/\/+$/, "").normalize("NFC");
  return windows ? clean(left).toLowerCase() === clean(right).toLowerCase() : clean(left) === clean(right);
}

async function call(method, path, body) {
  const { port, token } = harness.daemonInfo();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function finished(operation) {
  for (let attempt = 0; attempt < 6000; attempt++) {
    const current = await harness.api("GET", `/api/v1/git/operations/${operation.id}`);
    if (current.state !== "running") return current;
    await sleep(100);
  }
  throw new Error(`operation ${operation.id} did not finish`);
}

async function createWorktree(project, body) {
  const started = await call("POST", `/api/v1/projects/${project.id}/worktrees`, body);
  if (started.status !== 202) return { operation: null, refused: started.body?.error ?? started.body };
  return { operation: await finished(started.body), refused: null };
}

async function worktreeById(project, id) {
  const list = await harness.api("GET", `/api/v1/projects/${project.id}/worktrees`);
  return {
    list,
    worktree: list.worktrees.find((item) => item.id === id) ?? null,
  };
}

async function removeWorktree(worktree) {
  const check = await harness.api("GET", `/api/v1/worktrees/${worktree.id}/removal`);
  if (!check.allowed) return { check, operation: null };
  const started = await harness.api("POST", `/api/v1/worktrees/${worktree.id}/remove`, {
    path: check.path,
    head: check.head,
  });
  return { check, operation: await finished(started) };
}

async function writerProfile() {
  await harness.api("POST", "/api/v1/agents", {
    id: "git-writer",
    name: "Writes its working directory",
    command: harness.fixture,
    args: ["write-cwd", "notes.txt"],
  });
}

async function runIn(project, worktree) {
  const session = await harness.api("POST", "/api/v1/sessions", {
    project_id: project.id,
    worktree_id: worktree.id,
    profile_id: "git-writer",
    cols: 100,
    rows: 30,
  });
  const notes = join(worktree.path, "notes.txt");
  for (let attempt = 0; attempt < 200 && !existsSync(notes); attempt++) await sleep(50);
  await harness.api("POST", `/api/v1/sessions/${session.id}/stop`);
  for (let attempt = 0; attempt < 200; attempt++) {
    const current = await harness.api("GET", `/api/v1/sessions/${session.id}`);
    if (!["starting", "running", "stopping"].includes(current.status)) break;
    await sleep(50);
  }
  return {
    session,
    written: existsSync(notes) ? readFileSync(notes, "utf8").trim() : null,
  };
}

async function pathsWithSpacesAndUnicode() {
  const problems = [];
  const metrics = {};
  const parent = join(harness.home, "dossier avec espaces", "ünïcödé 漢字");
  const project = await harness.api("POST", "/api/v1/projects", {
    path: repository(join(parent, "dépôt")),
  });
  const decomposed = "décomposé";
  const destination = join(parent, `arbre ${decomposed}`);
  const created = await createWorktree(project, {
    mode: "new_branch",
    branch: "feature/ünïcode",
    path: destination,
  });
  if (created.operation?.state !== "succeeded") {
    problems.push(`creation failed: ${JSON.stringify(created.refused ?? created.operation)}`);
    return {
      id: "Q-01",
      name: "paths with spaces, accents, CJK and decomposed Unicode",
      problems,
      metrics,
    };
  }
  const { worktree } = await worktreeById(project, created.operation.worktree_id);
  metrics.normalizedOnDisk =
    existsSync(destination.normalize("NFC")) && existsSync(destination.normalize("NFD"));
  if (worktree?.branch !== "feature/ünïcode") problems.push(`branch is ${worktree?.branch}`);
  const run = await runIn(project, worktree);
  if (!run.session.cwd || !same(run.session.cwd, worktree.path))
    problems.push(`session cwd ${run.session.cwd}`);
  if (!run.written?.startsWith("written in ") || !same(run.written.slice(11), worktree.path)) {
    problems.push(`the session wrote ${JSON.stringify(run.written)}`);
  }
  const status = await harness.api("GET", `/api/v1/worktrees/${worktree.id}/status?refresh=true`);
  if (!status.entries.some((entry) => entry.path === "notes.txt" && entry.kind === "untracked")) {
    problems.push(`status lists ${status.entries.map((entry) => entry.path).join(", ")}`);
  }
  const blocked = await removeWorktree(worktree);
  if (blocked.operation || !blocked.check.blockers.some((blocker) => blocker.code === "untracked_files")) {
    problems.push(`removal with an untracked file: ${JSON.stringify(blocked.check.blockers)}`);
  }
  rmSync(join(worktree.path, "notes.txt"));
  const removed = await removeWorktree(worktree);
  if (removed.operation?.state !== "succeeded") problems.push(`removal: ${JSON.stringify(removed)}`);
  if (existsSync(worktree.path)) problems.push("the folder is still there after removal");
  if (!git(project.path, ["branch", "--list", "feature/ünïcode"]).includes("feature/ünïcode")) {
    problems.push("the branch was deleted");
  }
  return {
    id: "Q-01",
    name: "paths with spaces, accents, CJK and decomposed Unicode",
    problems,
    metrics,
  };
}

async function longPath() {
  const problems = [];
  const project = await harness.api("POST", "/api/v1/projects", {
    path: repository(join(harness.home, "long")),
  });
  let destination = join(harness.home, "long-paths");
  while (destination.length < (windows ? 300 : 1100))
    destination = join(destination, "a-rather-long-folder-name");
  const created = await createWorktree(project, {
    mode: "new_branch",
    branch: "feature/long",
    path: destination,
  });
  const metrics = { length: destination.length };
  if (created.operation?.state === "succeeded") {
    metrics.outcome = "created";
    const { worktree } = await worktreeById(project, created.operation.worktree_id);
    const status = await call("GET", `/api/v1/worktrees/${worktree.id}/status?refresh=true`);
    metrics.status = status.status;
    if (status.status !== 200) problems.push(`status of the long path: ${JSON.stringify(status.body)}`);
    const removed = await removeWorktree(worktree);
    if (removed.operation?.state !== "succeeded") problems.push(`removal: ${JSON.stringify(removed)}`);
  } else {
    metrics.outcome = created.refused?.code ?? created.operation?.error_code;
    metrics.message = (created.refused?.message ?? created.operation?.error ?? "").slice(0, 200);
    metrics.folderLeft = existsSync(destination);
    if (metrics.folderLeft) problems.push("a failed creation left its folder behind");
    const listed = git(project.path, ["worktree", "list", "--porcelain"]);
    if (listed.includes("a-rather-long-folder-name"))
      problems.push("Git lists a working tree after a failed creation");
    const tracked = await harness.api("GET", `/api/v1/projects/${project.id}/worktrees`);
    if (tracked.worktrees.length !== 1) problems.push("a failed creation left a tracked working tree");
  }
  return {
    id: "Q-02",
    name: "a destination longer than the platform's usual limit",
    problems,
    metrics,
  };
}

async function letterCase() {
  const problems = [];
  const root = repository(join(harness.home, "CaseRepo"));
  const project = await harness.api("POST", "/api/v1/projects", { path: root });
  const created = await createWorktree(project, {
    mode: "new_branch",
    branch: "feature/case",
    path: join(harness.home, "CaseTree"),
  });
  if (created.operation?.state !== "succeeded") {
    problems.push(`creation failed: ${JSON.stringify(created)}`);
    return {
      id: "Q-03",
      name: "letter case of paths and branches",
      problems,
      metrics: {},
    };
  }
  const variant = join(harness.home, "casetree");
  const insensitive = existsSync(variant);
  const imported = await call("POST", `/api/v1/projects/${project.id}/worktrees/import`, { path: variant });
  const metrics = {
    caseInsensitive: insensitive,
    importStatus: imported.status,
    importCode: imported.body?.error?.code,
  };
  if (insensitive && imported.body?.error?.code !== "worktree_tracked") {
    problems.push(`importing the same folder in other letters: ${JSON.stringify(imported.body)}`);
  }
  if (!insensitive && imported.status < 400) problems.push("a folder that does not exist was imported");
  const { list } = await worktreeById(project, created.operation.worktree_id);
  const before = git(root, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
  const branch = await call("POST", `/api/v1/repositories/${list.repository.id}/branches`, {
    name: "Feature/Case",
    start: "main",
  });
  const after = git(root, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
  metrics.otherCaseBranch = branch.status === 201 ? "created" : branch.body?.error?.code;
  metrics.branchesListedByGit = after
    .trim()
    .split("\n")
    .filter((name) => /case$/i.test(name))
    .join(",");
  if (branch.status !== 201 && before !== after) problems.push("a refused branch changed the references");
  return {
    id: "Q-03",
    name: "letter case of paths and branches",
    problems,
    metrics,
  };
}

async function linkedFolders() {
  const problems = [];
  const real = join(harness.home, "real-parent");
  repository(join(real, "linked-repo"));
  const link = join(harness.home, "link-parent");
  symlinkSync(real, link, windows ? "junction" : "dir");
  const project = await harness.api("POST", "/api/v1/projects", {
    path: join(link, "linked-repo"),
  });
  const created = await createWorktree(project, {
    mode: "new_branch",
    branch: "feature/linked",
  });
  const metrics = {
    kind: windows ? "junction" : "symbolic link",
    projectPath: project.path,
  };
  if (created.operation?.state !== "succeeded") {
    problems.push(`creation through a link failed: ${JSON.stringify(created)}`);
    return {
      id: "Q-04",
      name: "a repository reached through a link",
      problems,
      metrics,
    };
  }
  const { worktree, list } = await worktreeById(project, created.operation.worktree_id);
  metrics.worktreePath = worktree.path;
  if (!existsSync(worktree.path)) problems.push(`the working tree is not at ${worktree.path}`);
  const home = list.worktrees.find((item) => item.home);
  if (!home || !same(realpathSync.native(home.path), realpathSync.native(join(real, "linked-repo")))) {
    problems.push(`the project folder resolves to ${home?.path}`);
  }
  const run = await runIn(project, worktree);
  if (!run.written || !same(realpathSync.native(run.written.slice(11)), realpathSync.native(worktree.path))) {
    problems.push(`the session wrote ${JSON.stringify(run.written)}`);
  }
  rmSync(join(worktree.path, "notes.txt"), { force: true });
  const removed = await removeWorktree(worktree);
  if (removed.operation?.state !== "succeeded") problems.push(`removal: ${JSON.stringify(removed)}`);
  if (!existsSync(join(real, "linked-repo", "README.md"))) problems.push("the main working tree lost files");
  return {
    id: "Q-04",
    name: "a repository reached through a link",
    problems,
    metrics,
  };
}

function fastImport(path) {
  const stream = [];
  const time = 1_767_225_600;
  const commit = (ref, mark, message, changes, from) => {
    stream.push(
      `commit ${ref}`,
      `mark :${mark}`,
      `committer Q <q@agent-bridge.invalid> ${time + mark} +0000`,
    );
    stream.push(`data ${Buffer.byteLength(message)}`, message);
    if (from) stream.push(`from :${from}`);
    for (const line of changes) stream.push(line);
    stream.push("");
  };
  const file = (index) => `src/part-${index % 100}/file-${index}.txt`;
  const inline = (path, text) => [`M 100644 inline ${path}`, `data ${Buffer.byteLength(text)}`, text];
  const initial = [];
  for (let index = 0; index < FILES; index++)
    initial.push(...inline(file(index), `file ${index}\n`.repeat(4)));
  commit("refs/heads/main", 1, "Many files", initial);
  const fork = Math.max(1, COMMITS - 100);
  for (let index = 2; index <= COMMITS; index++) {
    commit(
      "refs/heads/main",
      index,
      `Change ${index}`,
      inline(file(index % FILES), `changed ${index}\n`),
      index - 1,
    );
  }
  for (let index = 0; index < AHEAD; index++) {
    const mark = COMMITS + 1 + index;
    commit(
      "refs/heads/feature",
      mark,
      `Feature ${index}`,
      inline(`feature/step-${index}.txt`, `${index}\n`),
      index === 0 ? fork : mark - 1,
    );
  }
  git(path, ["fast-import", "--quiet"], `${stream.join("\n")}\n`);
  git(path, ["checkout", "--quiet", "--force", "main"]);
}

async function timed(label, action, timings) {
  const samples = [];
  let result;
  for (let index = 0; index < REPEATS; index++) {
    const started = now();
    result = await action();
    samples.push(now() - started);
  }
  timings[label] = {
    p50Ms: round(percentile(samples, 50)),
    maxMs: round(Math.max(...samples)),
  };
  return result;
}

async function largeRepository() {
  const problems = [];
  const path = join(harness.home, "large");
  mkdirSync(path);
  git(path, ["init", "--quiet"]);
  const preparing = now();
  fastImport(path);
  const metrics = {
    files: FILES,
    commits: COMMITS,
    ahead: AHEAD,
    prepareMs: round(now() - preparing),
  };
  for (let index = 0; index < MODIFIED; index++) {
    writeFileSync(join(path, `src/part-${index % 100}/file-${index}.txt`), `edited ${index}\n`);
  }
  for (let index = 0; index < UNTRACKED; index++) writeFileSync(join(path, `scratch-${index}.txt`), "new\n");
  const project = await harness.api("POST", "/api/v1/projects", { path });
  const timings = {};
  const list = await timed(
    "list working trees",
    () => harness.api("GET", `/api/v1/projects/${project.id}/worktrees`),
    timings,
  );
  const home = list.worktrees[0];
  const repositoryId = list.repository.id;
  const status = await timed(
    "status",
    () => harness.api("GET", `/api/v1/worktrees/${home.id}/status?refresh=true`),
    timings,
  );
  if (status.entries.length !== MODIFIED + UNTRACKED) {
    problems.push(`status lists ${status.entries.length} entries, Git has ${MODIFIED + UNTRACKED}`);
  }
  await timed(
    "diff of one file",
    () => harness.api("GET", `/api/v1/worktrees/${home.id}/diff?path=src/part-1/file-1.txt`),
    timings,
  );
  const first = await timed(
    "history, first page",
    () => harness.api("GET", `/api/v1/worktrees/${home.id}/history?limit=100`),
    timings,
  );
  const skip = Math.max(0, COMMITS - 1000);
  const deep = await timed(
    `history, page at ${skip}`,
    () =>
      harness.api("GET", `/api/v1/worktrees/${home.id}/history?start=${first.start}&skip=${skip}&limit=100`),
    timings,
  );
  if (first.commits.length !== 100 || deep.commits.length === 0) problems.push("history pages are short");
  await timed("branches", () => harness.api("GET", `/api/v1/repositories/${repositoryId}/branches`), timings);
  const comparison = await timed(
    "compare from the common ancestor",
    () =>
      harness.api(
        "GET",
        `/api/v1/repositories/${repositoryId}/compare?base=main&head=feature&mode=merge_base`,
      ),
    timings,
  );
  if (comparison.ahead !== AHEAD || comparison.behind !== COMMITS - Math.max(1, COMMITS - 100)) {
    problems.push(`compare says ${comparison.ahead} ahead and ${comparison.behind} behind`);
  }
  await timed(
    "commit details",
    () => harness.api("GET", `/api/v1/repositories/${repositoryId}/commits/HEAD`),
    timings,
  );
  const creating = now();
  const created = await createWorktree(project, {
    mode: "existing_branch",
    branch: "feature",
  });
  timings["create a working tree"] = {
    p50Ms: round(now() - creating),
    maxMs: round(now() - creating),
  };
  if (created.operation?.state !== "succeeded") {
    problems.push(`creation failed: ${JSON.stringify(created)}`);
  } else {
    const { worktree } = await worktreeById(project, created.operation.worktree_id);
    const removing = now();
    const removed = await removeWorktree(worktree);
    timings["remove a working tree"] = {
      p50Ms: round(now() - removing),
      maxMs: round(now() - removing),
    };
    if (removed.operation?.state !== "succeeded")
      problems.push(`removal: ${JSON.stringify(removed.check.blockers)}`);
  }
  metrics.timings = timings;
  return {
    id: "Q-05",
    name: `a repository of ${FILES} files and ${COMMITS + AHEAD} commits`,
    problems,
    metrics,
  };
}

async function readOnlyParent() {
  const id = "Q-06";
  const name = "a destination inside a folder the user cannot write to";
  const problems = [];
  const project = await harness.api("POST", "/api/v1/projects", {
    path: repository(join(harness.home, "permissions")),
  });
  const locked = join(harness.home, "locked-parent");
  mkdirSync(locked);
  // On Windows, Everyone (S-1-1-0) may not add files or folders in it.
  const lock = (on) =>
    windows
      ? execFileSync(
          "icacls",
          [locked, ...(on ? ["/deny", "*S-1-1-0:(WD,AD)"] : ["/remove:d", "*S-1-1-0"])],
          {
            stdio: "ignore",
          },
        )
      : chmodSync(locked, on ? 0o555 : 0o755);
  lock(true);
  // Some accounts are not stopped by these permissions (root, or the account
  // of GitHub's Windows runners, which can still create folders where
  // Everyone is denied). Agent Bridge then rightly finds the folder writable,
  // and there is nothing to qualify.
  try {
    mkdirSync(join(locked, "probe"));
    rmdirSync(join(locked, "probe"));
    lock(false);
    return {
      id,
      name,
      problems: [],
      metrics: { deniedHere: false },
      skipped: "this account can create folders there despite its permissions",
    };
  } catch {
    // Refused, as for an ordinary account.
  }
  const destination = join(locked, "tree");
  const metrics = { deniedHere: true };
  try {
    const created = await createWorktree(project, {
      mode: "new_branch",
      branch: "feature/locked",
      path: destination,
    });
    metrics.outcome = created.refused?.code ?? created.operation?.state;
    metrics.code = created.operation?.error_code ?? null;
    if (created.operation?.state === "succeeded")
      problems.push("a working tree was created in a read-only folder");
    if (existsSync(destination)) problems.push("a folder was left in the read-only folder");
    if (git(project.path, ["worktree", "list", "--porcelain"]).includes("locked-parent")) {
      problems.push("Git lists a working tree after the failure");
    }
    const tracked = await harness.api("GET", `/api/v1/projects/${project.id}/worktrees`);
    if (tracked.worktrees.length !== 1) problems.push("the failure left a tracked working tree");
    const branches = git(project.path, ["branch", "--list", "feature/locked"]).trim();
    metrics.branchLeft = branches.length > 0;
    if (metrics.branchLeft) problems.push("the failed creation left the branch feature/locked");
    if (created.refused?.code !== "unsafe_destination")
      problems.push("the folder was not refused before Git ran");
  } finally {
    lock(false);
  }
  return { id, name, problems, metrics };
}

function events(token) {
  const { port } = harness.daemonInfo();
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/events`, ["agent-bridge.v1", `auth.${token}`]);
  const waiting = new Set();
  socket.onmessage = (event) => {
    if (typeof event.data !== "string") return;
    const message = JSON.parse(event.data);
    for (const waiter of waiting) {
      if (waiter.matches(message)) {
        waiting.delete(waiter);
        waiter.done(message);
      }
    }
  };
  return {
    opened: new Promise((done, fail) => {
      socket.onopen = done;
      socket.onerror = fail;
    }),
    next(matches, ms) {
      return new Promise((done, fail) => {
        const waiter = { matches, done };
        waiting.add(waiter);
        setTimeout(() => {
          if (waiting.delete(waiter)) fail(new Error(`no matching event within ${ms} ms`));
        }, ms);
      });
    },
    close: () => socket.close(),
  };
}

async function manyBranchesTreesAndSessions() {
  const problems = [];
  const path = repository(join(harness.home, "many"));
  for (let index = 0; index < SMALL_FILES; index++) {
    const folder = join(path, "src", `part-${index % 20}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `file-${index}.txt`), `line ${index}\n`);
  }
  git(path, ["add", "-A"]);
  git(path, ["commit", "--quiet", "-m", "Add the files"]);
  const head = git(path, ["rev-parse", "HEAD"]).trim();
  git(
    path,
    ["update-ref", "--stdin"],
    Array.from(
      { length: BRANCHES },
      (_, index) => `create refs/heads/load/branch-${String(index).padStart(4, "0")} ${head}\n`,
    ).join(""),
  );
  const project = await harness.api("POST", "/api/v1/projects", { path });
  const repositoryId = (await harness.api("GET", `/api/v1/projects/${project.id}/worktrees`)).repository.id;
  const timings = {};
  const metrics = {
    files: SMALL_FILES + 1,
    branches: BRANCHES + 1,
    worktrees: TREES + 1,
    sessions: SESSIONS,
  };

  const creations = [];
  for (let index = 0; index < TREES && problems.length === 0; index++) {
    const started = now();
    const created = await createWorktree(project, { mode: "new_branch", branch: `feature/tree-${index}` });
    creations.push(now() - started);
    if (created.operation?.state !== "succeeded")
      problems.push(`creation ${index}: ${JSON.stringify(created)}`);
  }
  timings["create a working tree"] = {
    p50Ms: round(percentile(creations, 50)),
    maxMs: round(Math.max(...creations)),
  };
  const list = await timed(
    "list working trees",
    () => harness.api("GET", `/api/v1/projects/${project.id}/worktrees`),
    timings,
  );
  if (list.worktrees.length !== TREES + 1) problems.push(`${list.worktrees.length} working trees listed`);
  const branches = await timed(
    "branches",
    () => harness.api("GET", `/api/v1/repositories/${repositoryId}/branches`),
    timings,
  );
  const local = branches.references.filter((reference) => reference.kind === "branch");
  if (local.length !== BRANCHES + TREES + 1 || branches.truncated) {
    problems.push(`${local.length} local branches listed, Git has ${BRANCHES + TREES + 1}`);
  }
  const checkedOut = local.filter((reference) => reference.worktree_id !== null).length;
  if (checkedOut !== TREES + 1) problems.push(`${checkedOut} branches shown as checked out`);

  const managed = list.worktrees.filter((worktree) => worktree.origin === "managed");
  const sessions = [];
  for (const worktree of managed.slice(0, SESSIONS)) {
    sessions.push(
      await harness.api("POST", "/api/v1/sessions", {
        project_id: project.id,
        worktree_id: worktree.id,
        profile_id: "git-writer",
        cols: 100,
        rows: 30,
      }),
    );
  }
  for (const worktree of managed.slice(0, SESSIONS)) {
    const notes = join(worktree.path, "notes.txt");
    for (let attempt = 0; attempt < 200 && !existsSync(notes); attempt++) await sleep(50);
    if (!existsSync(notes)) problems.push(`no file written in ${worktree.path}`);
  }

  let peak = 0;
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      peak = Math.max(peak, (await harness.api("GET", "/api/v1/status")).git.processes);
      await sleep(5);
    }
  })();
  const started = now();
  const statuses = await Promise.all(
    list.worktrees.map((worktree) =>
      harness.api("GET", `/api/v1/worktrees/${worktree.id}/status?refresh=true`),
    ),
  );
  metrics.allStatusesMs = round(now() - started);
  sampling = false;
  await sampler;
  metrics.gitProcessesPeak = peak;
  if (peak < 1 || peak > 8) problems.push(`${peak} Git processes at once`);
  list.worktrees.forEach((worktree, index) => {
    const paths = statuses[index].entries.map((entry) => entry.path);
    const running = managed.slice(0, SESSIONS).some((item) => item.id === worktree.id);
    const expected = running ? ["notes.txt"] : [];
    if (JSON.stringify(paths) !== JSON.stringify(expected)) {
      problems.push(`${worktree.path} shows ${JSON.stringify(paths)}, expected ${JSON.stringify(expected)}`);
    }
  });
  for (const session of sessions) {
    const current = await harness.api("GET", `/api/v1/sessions/${session.id}`);
    const worktree = managed.find((item) => item.id === current.worktree_id);
    if (!worktree || !same(current.cwd, worktree.path))
      problems.push(`session ${session.id} runs in ${current.cwd}`);
  }

  const watched = managed[0];
  const stream = events(await harness.browserToken());
  await stream.opened;
  const noticed = [];
  await sleep(2500);
  for (let turn = 0; turn < REPEATS; turn++) {
    const event = stream.next(
      (message) => message.type === "git_status_changed" && message.worktree_id === watched.id,
      30_000,
    );
    const committed = now();
    writeFileSync(join(watched.path, `outside-${turn}.txt`), "written outside Agent Bridge\n");
    git(watched.path, ["add", `outside-${turn}.txt`]);
    git(watched.path, ["commit", "--quiet", "-m", `Commit ${turn} from outside`]);
    try {
      await event;
      noticed.push(now() - committed);
    } catch (error) {
      problems.push(`an outside commit was not announced: ${error.message}`);
    }
    await sleep(2500);
  }
  stream.close();
  if (noticed.length > 0) {
    timings["outside commit announced"] = {
      p50Ms: round(percentile(noticed, 50)),
      maxMs: round(Math.max(...noticed)),
    };
  }
  metrics.daemonRssMiB = mib(processSample(harness.daemonInfo().pid).rss);
  for (const session of sessions) await harness.api("POST", `/api/v1/sessions/${session.id}/stop`);
  metrics.timings = timings;
  return {
    id: "Q-07",
    name: `${BRANCHES + 1} branches, ${TREES + 1} working trees and ${SESSIONS} sessions in one repository`,
    problems,
    metrics,
  };
}

// Reads, a diff, a new working tree and its removal through the API, in a
// repository prepared with one configuration. Returns what went wrong.
// Projects added by exerciseRepository, by label. They are not found again by
// path: the daemon returns paths in their long form, and a temporary folder
// can be given in its short form (RUNNER~1 on GitHub's Windows runners).
const exercised = new Map();

async function exerciseRepository(label, path, problems) {
  const project = await harness.api("POST", "/api/v1/projects", { path });
  const listed = await harness.api("GET", `/api/v1/projects/${project.id}/worktrees`);
  exercised.set(label, { project, listed });
  const home = listed.worktrees.find((item) => item.main) ?? listed.worktrees[0];
  if (!home) {
    problems.push(
      `${label}: the project has no working tree (${listed.repository?.state ?? "no repository"})`,
    );
    return "not linked";
  }
  const status = await call("GET", `/api/v1/worktrees/${home.id}/status?refresh=true`);
  if (status.status !== 200) problems.push(`${label}: status ${JSON.stringify(status.body)}`);
  else if (status.body.entries.length !== 0)
    problems.push(
      `${label}: a clean checkout lists ${status.body.entries.map((entry) => entry.path).join(", ")}`,
    );
  const history = await call("GET", `/api/v1/worktrees/${home.id}/history?limit=10`);
  if (history.status !== 200 || history.body.commits.length < 2)
    problems.push(`${label}: history ${JSON.stringify(history.body).slice(0, 300)}`);
  const branches = await call("GET", `/api/v1/repositories/${listed.repository.id}/branches`);
  if (branches.status !== 200) problems.push(`${label}: branches ${JSON.stringify(branches.body)}`);
  writeFileSync(join(path, "README.md"), "changed by the qualification\n");
  const diff = await call("GET", `/api/v1/worktrees/${home.id}/diff?path=README.md`);
  if (diff.status !== 200 || !diff.body.patch?.text.includes("+changed by the qualification"))
    problems.push(`${label}: diff ${JSON.stringify(diff.body).slice(0, 300)}`);
  git(path, ["checkout", "--quiet", "--", "README.md"]);
  const created = await createWorktree(project, { mode: "new_branch", branch: `qualify/${label}` });
  if (created.operation?.state !== "succeeded") {
    problems.push(`${label}: creation ${JSON.stringify(created.refused ?? created.operation)}`);
    return "creation failed";
  }
  const { worktree } = await worktreeById(project, created.operation.worktree_id);
  const added = await call("GET", `/api/v1/worktrees/${worktree.id}/status?refresh=true`);
  if (added.status !== 200 || added.body.entries.length !== 0)
    problems.push(`${label}: new working tree status ${JSON.stringify(added.body).slice(0, 300)}`);
  const removed = await removeWorktree(worktree);
  if (removed.operation?.state !== "succeeded")
    problems.push(`${label}: removal ${JSON.stringify(removed.check.blockers ?? removed.operation)}`);
  return problems.some((problem) => problem.startsWith(`${label}:`)) ? "failed" : "ok";
}

function commitTwice(path, extra = () => {}) {
  writeFileSync(join(path, "README.md"), "qualification\n");
  mkdirSync(join(path, "src"), { recursive: true });
  mkdirSync(join(path, "docs"), { recursive: true });
  writeFileSync(join(path, "src", "main.txt"), "source\n");
  writeFileSync(join(path, "docs", "guide.txt"), "documentation\n");
  extra();
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "Initial commit"]);
  writeFileSync(join(path, "src", "main.txt"), "source, second version\n");
  git(path, ["commit", "--quiet", "-am", "Second commit"]);
}

async function advancedConfigurations() {
  const problems = [];
  const metrics = {};
  const base = join(harness.home, "configurations");
  mkdirSync(base, { recursive: true });

  const sha256 = join(base, "sha256");
  mkdirSync(sha256);
  git(sha256, ["init", "--quiet", "--object-format=sha256"]);
  commitTwice(sha256);
  metrics.sha256 = await exerciseRepository("sha256", sha256, problems);

  const sparse = join(base, "sparse");
  mkdirSync(sparse);
  git(sparse, ["init", "--quiet"]);
  commitTwice(sparse);
  git(sparse, ["sparse-checkout", "set", "--cone", "src"]);
  if (existsSync(join(sparse, "docs", "guide.txt"))) problems.push("sparse: the checkout kept docs/");
  metrics.sparse = await exerciseRepository("sparse", sparse, problems);

  const perWorktree = join(base, "worktree-config");
  mkdirSync(perWorktree);
  git(perWorktree, ["init", "--quiet"]);
  commitTwice(perWorktree);
  git(perWorktree, ["config", "extensions.worktreeConfig", "true"]);
  git(perWorktree, ["config", "--worktree", "core.bare", "false"]);
  metrics.worktreeConfig = await exerciseRepository("worktree-config", perWorktree, problems);

  // A partial clone of a local repository: reads must not fetch, so a diff of
  // a blob that was never downloaded fails instead of reaching the source.
  const source = join(base, "partial-source");
  mkdirSync(source);
  git(source, ["init", "--quiet"]);
  commitTwice(source, () => writeFileSync(join(source, "docs", "old.txt"), "only in history\n"));
  git(source, ["rm", "--quiet", "docs/old.txt"]);
  git(source, ["commit", "--quiet", "-m", "Remove old.txt"]);
  git(source, ["config", "uploadpack.allowFilter", "true"]);
  const partial = join(base, "partial");
  const url = `file://${source.replaceAll("\\", "/").replace(/^([A-Za-z]):/, "/$1:")}`;
  execFileSync("git", [...identity, "clone", "--quiet", "--filter=blob:none", url, partial], {
    stdio: "pipe",
  });
  metrics.partialClone = await exerciseRepository("partial", partial, problems);
  const { listed: linked } = exercised.get("partial");
  const first = git(partial, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  git(source, ["config", "uploadpack.allowFilter", "false"]);
  const before = git(partial, ["count-objects", "-v"]);
  const old = await call("GET", `/api/v1/repositories/${linked.repository.id}/commits/${first}`);
  const after = git(partial, ["count-objects", "-v"]);
  metrics.partialOldCommit = old.status;
  if (before !== after) problems.push("partial: reading an old commit downloaded objects");

  const lfsVersion = spawnSync("git", ["lfs", "version"], { encoding: "utf8" });
  if (lfsVersion.status !== 0) {
    metrics.lfs = "git-lfs not installed";
  } else {
    metrics.lfsVersion = lfsVersion.stdout.trim().split(" ")[0];
    const lfs = join(base, "lfs");
    mkdirSync(lfs);
    git(lfs, ["init", "--quiet"]);
    git(lfs, ["lfs", "install", "--local"]);
    git(lfs, ["lfs", "track", "*.bin"]);
    commitTwice(lfs, () => writeFileSync(join(lfs, "src", "data.bin"), Buffer.alloc(4096, 7)));
    const pointer = git(lfs, ["show", "HEAD:src/data.bin"]);
    if (!pointer.startsWith("version https://git-lfs"))
      problems.push("lfs: the file was not stored as a pointer");
    metrics.lfs = await exerciseRepository("lfs", lfs, problems);
  }
  return {
    id: "Q-08",
    name: "SHA-256, sparse checkout, extensions.worktreeConfig, partial clone and Git LFS repositories",
    problems,
    metrics,
  };
}

const SCENARIOS = [
  pathsWithSpacesAndUnicode,
  longPath,
  letterCase,
  linkedFolders,
  largeRepository,
  readOnlyParent,
  manyBranchesTreesAndSessions,
  advancedConfigurations,
];

async function main() {
  const port = await freePort();
  harness.cli(["start", "--port", String(port)]);
  const status = await harness.api("GET", "/api/v1/status");
  if (!status.git.worktrees) throw new Error(`Git ${status.git.version} does not support working trees`);
  await writerProfile();
  const results = [];
  const only = options.only?.split(",").map((name) => name.trim());
  for (const scenario of SCENARIOS.filter((item) => !only || only.includes(item.name))) {
    let result;
    try {
      result = await scenario();
    } catch (error) {
      result = {
        id: scenario.name,
        name: scenario.name,
        problems: [String(error.stack ?? error)],
        metrics: {},
      };
    }
    result.ok = result.problems.length === 0;
    results.push(result);
    const shown = Object.entries(result.metrics)
      .filter(([, value]) => typeof value !== "object")
      .map(([key, value]) => `${key}=${value}`)
      .join(" ");
    const verdict = result.skipped ? "SKIP" : result.ok ? "PASS" : "FAIL";
    console.log(`${verdict} ${result.id} ${result.name} | ${result.skipped ?? shown}`);
    for (const problem of result.problems) console.log(`     ${problem}`);
    for (const [label, timing] of Object.entries(result.metrics.timings ?? {})) {
      console.log(`     ${label}: ${timing.p50Ms} ms (max ${timing.maxMs} ms)`);
    }
  }
  const gitVersion = spawnSync("git", ["--version"], {
    encoding: "utf8",
  }).stdout.trim();
  return {
    machine: machine(),
    version: status.version,
    git: gitVersion,
    results,
  };
}

let failed = true;
try {
  const report = await main();
  failed = report.results.some((result) => !result.ok);
  console.log(
    `\n${report.results.filter((result) => result.ok && !result.skipped).length} of ${report.results.filter((result) => !result.skipped).length} Git scenarios passed on ${report.machine.os} (${report.machine.arch}) with ${report.git}`,
  );
  if (options.out) writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`);
} finally {
  harness.cleanup();
}
process.exitCode = failed ? 1 : 0;
