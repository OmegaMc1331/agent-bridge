import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import xtermHeadless from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";

const { Terminal } = xtermHeadless;
const { Unicode11Addon } = unicode11;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const recordingsDir = process.env.FIDELITY_RECORDINGS ?? join(root, "tests", "fidelity");
const snapshotTool = process.env.SNAPSHOT_TOOL;
const randomCuts = Number(process.env.FIDELITY_RANDOM_CUTS ?? 24);

function createTerminal(cols, rows) {
  const term = new Terminal({ cols, rows, scrollback: 10000, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  return term;
}

function write(term, data) {
  return new Promise((done) => term.write(data, done));
}

function cellKey(cell) {
  const chars = cell.getChars() || " ";
  const linesOrInverse =
    cell.isInverse() || cell.isUnderline() || cell.isStrikethrough() || cell.isOverline();
  if (chars === " " && !linesOrInverse) {
    return [" ", cell.getWidth(), 0, -1, cell.getBgColorMode(), cell.getBgColor(), 0, 0, 0, 0, 0, 0, 0].join(
      "|",
    );
  }
  return [
    chars,
    cell.getWidth(),
    cell.getFgColorMode(),
    cell.getFgColor(),
    cell.getBgColorMode(),
    cell.getBgColor(),
    cell.isBold(),
    cell.isDim(),
    cell.isItalic(),
    cell.isUnderline(),
    cell.isBlink(),
    cell.isInverse(),
    cell.isStrikethrough(),
    cell.isOverline(),
  ].join("|");
}

function isBlank(key) {
  return key === " |1|0|-1|0|-1|0|0|0|0|0|0|0" || key === " |1|0|-1|0|0|0|0|0|0|0|0|0";
}

function lineKeys(buffer, index, cols) {
  const line = buffer.getLine(index);
  if (!line) return { text: "", cells: [], wrapped: false };
  const cells = [];
  const cell = buffer.getNullCell();
  for (let x = 0; x < cols; x++) {
    line.getCell(x, cell);
    cells.push(cellKey(cell));
  }
  while (cells.length > 0 && isBlank(cells[cells.length - 1])) cells.pop();
  return { text: line.translateToString(true), cells, wrapped: line.isWrapped };
}

function capture(term) {
  const active = term.buffer.active;
  const normal = term.buffer.normal;
  const range = (buffer, start, count) =>
    Array.from({ length: count }, (_, i) => lineKeys(buffer, start + i, term.cols));
  return {
    type: active.type,
    cursor: [active.cursorX, active.cursorY],
    modes: { ...term.modes },
    screen: range(active, active.baseY, term.rows),
    normalScreen: active.type === "alternate" ? range(normal, normal.baseY, term.rows) : [],
    scrollback: range(normal, 0, normal.baseY),
  };
}

function firstDifference(expected, actual) {
  if (expected.type !== actual.type) return `active buffer ${actual.type}, expected ${expected.type}`;
  if (expected.cursor.join() !== actual.cursor.join())
    return `cursor ${actual.cursor}, expected ${expected.cursor}`;
  for (const [mode, value] of Object.entries(expected.modes)) {
    if (actual.modes[mode] !== value) return `mode ${mode}=${actual.modes[mode]}, expected ${value}`;
  }
  for (const part of ["screen", "normalScreen"]) {
    for (let i = 0; i < expected[part].length; i++) {
      const want = expected[part][i];
      const got = actual[part][i];
      if (want.cells.join("\n") !== got.cells.join("\n")) {
        const col = want.cells.findIndex((key, x) => key !== got.cells[x]);
        return `${part} row ${i} col ${col}: got ${JSON.stringify(got.text)}, expected ${JSON.stringify(want.text)} (${got.cells[col]} vs ${want.cells[col]})`;
      }
      if (want.wrapped !== got.wrapped) return `${part} row ${i} wrap flag ${got.wrapped}`;
    }
  }
  const restored = actual.scrollback.length;
  const expectedTail = expected.scrollback.slice(Math.max(0, expected.scrollback.length - restored));
  for (let i = 0; i < Math.min(restored, expectedTail.length); i++) {
    if (expectedTail[i].cells.join("\n") !== actual.scrollback[i].cells.join("\n")) {
      return `scrollback line ${i}/${restored}: got ${JSON.stringify(actual.scrollback[i].text)}, expected ${JSON.stringify(expectedTail[i].text)}`;
    }
  }
  if (restored < Math.min(expected.scrollback.length, 2000)) {
    return `scrollback has ${restored} lines, expected ${expected.scrollback.length}`;
  }
  return null;
}

function seededCuts(length, count, seed) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
  const cuts = new Set([length]);
  for (let k = 1; k < 10; k++) cuts.add(Math.floor((length * k) / 10));
  for (let i = 0; i < count; i++) cuts.add(Math.floor(next() * length));
  return [...cuts].filter((cut) => cut > 0).sort((a, b) => a - b);
}

function snapshots(recordingPath, cols, rows, cuts) {
  const args = [recordingPath, String(cols), String(rows), cuts.join(",")];
  const output = snapshotTool
    ? execFileSync(snapshotTool, args, { maxBuffer: 1 << 30 })
    : execFileSync(
        "cargo",
        ["run", "--quiet", "-p", "bridge-core", "--example", "terminal-snapshot", "--", ...args],
        { cwd: root, maxBuffer: 1 << 30 },
      );
  return output
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map((entry) => ({ ...entry, data: Buffer.from(entry.data, "hex") }));
}

const leftoverState =
  "\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?2004h\x1b[?1h\x1b=\x1b[5 q\x1b[?25l\x1b[4h\x1b[2;5r\x1b(0\x1b[31;44;1;4mleftover";

async function replaceContents(term, snapshot) {
  await write(term, "");
  term.reset();
  if (term.cols !== snapshot.cols || term.rows !== snapshot.rows) term.resize(snapshot.cols, snapshot.rows);
  await write(term, snapshot.data);
}

async function checkRecording(name, manifest) {
  const recordingPath = join(recordingsDir, manifest.file);
  const bytes = readFileSync(recordingPath);
  const cuts = seededCuts(bytes.length, randomCuts, bytes.length);
  const failures = [];
  const reused = createTerminal(manifest.cols, manifest.rows);
  for (const snapshot of snapshots(recordingPath, manifest.cols, manifest.rows, cuts)) {
    const live = createTerminal(manifest.cols, manifest.rows);
    const restored = createTerminal(snapshot.cols, snapshot.rows);
    await write(live, bytes.subarray(0, snapshot.cut));
    await write(restored, snapshot.data);
    await write(reused, leftoverState);
    await replaceContents(reused, snapshot);
    const expected = capture(live);
    const atRestore = firstDifference(expected, capture(restored));
    if (atRestore) failures.push(`cut ${snapshot.cut}: after restore: ${atRestore}`);
    const atReuse = firstDifference(expected, capture(reused));
    if (atReuse) failures.push(`cut ${snapshot.cut}: after reset and restore: ${atReuse}`);
    await write(live, bytes.subarray(snapshot.cut));
    await write(restored, bytes.subarray(snapshot.sequence));
    await write(reused, bytes.subarray(snapshot.sequence));
    const finalState = capture(live);
    const atEnd = firstDifference(finalState, capture(restored));
    if (atEnd) failures.push(`cut ${snapshot.cut}: after live output: ${atEnd}`);
    const atReuseEnd = firstDifference(finalState, capture(reused));
    if (atReuseEnd) failures.push(`cut ${snapshot.cut}: after reset, restore and live output: ${atReuseEnd}`);
  }
  return { name, cuts: cuts.length, bytes: bytes.length, failures };
}

const manifests = readdirSync(recordingsDir)
  .filter((file) => file.endsWith(".json"))
  .map((file) => [file.replace(/\.json$/, ""), JSON.parse(readFileSync(join(recordingsDir, file), "utf8"))]);

let failed = 0;
for (const [name, manifest] of manifests) {
  const result = await checkRecording(name, manifest);
  const status = result.failures.length === 0 ? "PASS" : "FAIL";
  console.log(`${status} ${name}: ${result.cuts} cut points over ${result.bytes} bytes (${manifest.source})`);
  for (const failure of result.failures.slice(0, 8)) console.log(`    ${failure}`);
  if (result.failures.length > 8) console.log(`    … ${result.failures.length - 8} more`);
  if (result.failures.length > 0) failed++;
}
console.log(`${manifests.length - failed}/${manifests.length} recordings reconstructed faithfully`);
process.exit(failed === 0 ? 0 : 1);
