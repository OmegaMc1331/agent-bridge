export type LineKind = "context" | "add" | "delete" | "note";

export interface DiffLine {
  kind: LineKind;
  text: string;
  old: number | null;
  new: number | null;
}

export interface Hunk {
  header: string;
  section: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  combined: boolean;
  lines: DiffLine[];
}

export type FileStatus = "added" | "deleted" | "renamed" | "copied" | "modified";

export interface FileSection {
  oldPath: string | null;
  newPath: string | null;
  status: FileStatus;
  similarity: number | null;
  binary: boolean;
  modeChange: string | null;
  combined: boolean;
  hunks: Hunk[];
}

const OCTAL = /^[0-7]{3}$/;

export function unquote(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) return value;
  const body = value.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (character !== "\\") {
      bytes.push(...encoder.encode(character));
      continue;
    }
    const next = body[index + 1];
    const octal = body.slice(index + 1, index + 4);
    if (OCTAL.test(octal)) {
      bytes.push(parseInt(octal, 8));
      index += 3;
      continue;
    }
    const escapes: Record<string, string> = {
      n: "\n",
      t: "\t",
      r: "\r",
      a: "\x07",
      b: "\b",
      f: "\f",
      v: "\v",
      '"': '"',
      "\\": "\\",
    };
    const replacement = next === undefined ? "\\" : (escapes[next] ?? next);
    bytes.push(...encoder.encode(replacement));
    index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function splitHeaderPaths(rest: string): [string, string] | null {
  if (rest.startsWith('"')) {
    let index = 1;
    while (index < rest.length) {
      if (rest[index] === "\\") index += 2;
      else if (rest[index] === '"') break;
      else index += 1;
    }
    const first = rest.slice(0, index + 1);
    const second = rest.slice(index + 2);
    return [unquote(first), unquote(second)];
  }
  const quoted = rest.indexOf(' "');
  if (quoted !== -1) return [rest.slice(0, quoted), unquote(rest.slice(quoted + 1))];
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === " ") {
    const first = rest.slice(0, half);
    const second = rest.slice(half + 1);
    if (first.slice(2) === second.slice(2)) return [first, second];
  }
  const split = rest.indexOf(" b/");
  if (split === -1) return null;
  return [rest.slice(0, split), rest.slice(split + 1)];
}

function stripPrefix(path: string): string {
  return path.startsWith("a/") || path.startsWith("b/") ? path.slice(2) : path;
}

function filePath(value: string): string | null {
  const raw = value.replace(/\t$/, "");
  if (raw === "/dev/null") return null;
  return stripPrefix(unquote(raw));
}

const HUNK = /^(@{2,}) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,(\d+))? \1(.*)$/;

function newSection(): FileSection {
  return {
    oldPath: null,
    newPath: null,
    status: "modified",
    similarity: null,
    binary: false,
    modeChange: null,
    combined: false,
    hunks: [],
  };
}

export function parsePatch(text: string): FileSection[] {
  const files: FileSection[] = [];
  let file: FileSection | null = null;
  let hunk: Hunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let width = 1;
  let oldMode: string | null = null;
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const begin = () => {
    file = newSection();
    files.push(file);
    hunk = null;
    oldMode = null;
    return file;
  };

  for (const line of lines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("diff --cc ") ||
      line.startsWith("diff --combined ")
    ) {
      const current = begin();
      if (line.startsWith("diff --git ")) {
        const paths = splitHeaderPaths(line.slice("diff --git ".length));
        if (paths) {
          current.oldPath = stripPrefix(paths[0]);
          current.newPath = stripPrefix(paths[1]);
        }
      } else {
        current.combined = true;
        const path = unquote(line.slice(line.indexOf(" ", 7) + 1));
        current.oldPath = path;
        current.newPath = path;
      }
      continue;
    }
    if (hunk !== null && file !== null) {
      const active: Hunk = hunk;
      if (line.startsWith("\\")) {
        active.lines.push({ kind: "note", text: line.slice(2), old: null, new: null });
        continue;
      }
      const prefix = line.slice(0, width);
      const open = active.combined
        ? newLeft > 0 || (prefix.includes("-") && !prefix.includes("+"))
        : oldLeft > 0 || newLeft > 0;
      if (open && (prefix.length === width || line === "") && /^[ +-]*$/.test(prefix)) {
        const content = line.slice(width);
        if (prefix.includes("+")) {
          active.lines.push({ kind: "add", text: content, old: null, new: newLine++ });
          newLeft -= 1;
        } else if (prefix.includes("-")) {
          active.lines.push({
            kind: "delete",
            text: content,
            old: active.combined ? null : oldLine++,
            new: null,
          });
          oldLeft -= 1;
        } else {
          active.lines.push({
            kind: "context",
            text: content,
            old: active.combined ? null : oldLine++,
            new: newLine++,
          });
          oldLeft -= 1;
          newLeft -= 1;
        }
        continue;
      }
    }
    const match = HUNK.exec(line);
    if (match) {
      const current = file ?? begin();
      const ats = (match[1] ?? "@@").length;
      const olds = (match[2] ?? "").trim().split(" ");
      const [oldStartText, oldCountText] = (olds[0] ?? "-0").slice(1).split(",");
      const oldStart = Number(oldStartText);
      const oldLines = oldCountText === undefined ? 1 : Number(oldCountText);
      const newStart = Number(match[3]);
      const newLines = match[4] === undefined ? 1 : Number(match[4]);
      width = ats - 1;
      const created: Hunk = {
        header: line,
        section: (match[5] ?? "").trim(),
        oldStart,
        oldLines,
        newStart,
        newLines,
        combined: width > 1,
        lines: [],
      };
      current.hunks.push(created);
      hunk = created;
      oldLine = oldStart;
      newLine = newStart;
      oldLeft = oldLines;
      newLeft = newLines;
      continue;
    }
    const current: FileSection = file ?? begin();
    hunk = null;
    if (line.startsWith("--- ")) {
      current.oldPath = filePath(line.slice(4));
      if (current.oldPath === null) current.status = "added";
    } else if (line.startsWith("+++ ")) {
      current.newPath = filePath(line.slice(4));
      if (current.newPath === null) current.status = "deleted";
    } else if (line.startsWith("new file mode")) {
      current.status = "added";
    } else if (line.startsWith("deleted file mode")) {
      current.status = "deleted";
    } else if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = unquote(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.newPath = unquote(line.slice("rename to ".length));
    } else if (line.startsWith("copy from ")) {
      current.status = "copied";
      current.oldPath = unquote(line.slice("copy from ".length));
    } else if (line.startsWith("copy to ")) {
      current.status = "copied";
      current.newPath = unquote(line.slice("copy to ".length));
    } else if (line.startsWith("similarity index ")) {
      current.similarity = Number.parseInt(line.slice("similarity index ".length), 10);
    } else if (line.startsWith("old mode ")) {
      oldMode = line.slice("old mode ".length);
    } else if (line.startsWith("new mode ")) {
      current.modeChange = `${oldMode ?? "?"} → ${line.slice("new mode ".length)}`;
    } else if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      current.binary = true;
    }
  }
  for (const section of files) {
    if (section.status === "added") section.oldPath = null;
    if (section.status === "deleted") section.newPath = null;
  }
  return files;
}

export function displayPath(file: FileSection): string {
  if ((file.status === "renamed" || file.status === "copied") && file.oldPath && file.newPath)
    return `${file.oldPath} → ${file.newPath}`;
  return file.newPath ?? file.oldPath ?? "";
}

export function linesOfFile(text: string): DiffLine[] {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line, index) => ({ kind: "add", text: line, old: null, new: index + 1 }));
}

export interface SideRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export function sideBySide(lines: DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  let deletes: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    const count = Math.max(deletes.length, adds.length);
    for (let index = 0; index < count; index++)
      rows.push({ left: deletes[index] ?? null, right: adds[index] ?? null });
    deletes = [];
    adds = [];
  };
  for (const line of lines) {
    if (line.kind === "delete") {
      if (adds.length > 0) flush();
      deletes.push(line);
    } else if (line.kind === "add") {
      adds.push(line);
    } else if (line.kind === "note") {
      const target = adds.length > 0 ? "right" : deletes.length > 0 ? "left" : "both";
      flush();
      rows.push({
        left: target === "right" ? null : line,
        right: target === "left" ? null : line,
      });
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

export type Segment =
  { kind: "lines"; lines: DiffLine[]; start: number } | { kind: "fold"; lines: DiffLine[]; start: number };

export const FOLD_CONTEXT = 3;
export const FOLD_MINIMUM = 8;

export function foldContext(lines: DiffLine[], expanded: ReadonlySet<number>): Segment[] {
  const segments: Segment[] = [];
  let index = 0;
  const pushLines = (slice: DiffLine[], start: number) => {
    if (slice.length === 0) return;
    const last = segments[segments.length - 1];
    if (last && last.kind === "lines") last.lines.push(...slice);
    else segments.push({ kind: "lines", lines: [...slice], start });
  };
  while (index < lines.length) {
    const line = lines[index];
    if (line && line.kind !== "context") {
      pushLines([line], index);
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end]?.kind === "context") end += 1;
    const run = lines.slice(index, end);
    const leading = index === 0 ? 0 : FOLD_CONTEXT;
    const trailing = end === lines.length ? 0 : FOLD_CONTEXT;
    const hidden = run.length - leading - trailing;
    if (hidden >= FOLD_MINIMUM && !expanded.has(index + leading)) {
      pushLines(run.slice(0, leading), index);
      segments.push({
        kind: "fold",
        lines: run.slice(leading, run.length - trailing),
        start: index + leading,
      });
      pushLines(run.slice(run.length - trailing), end - trailing);
    } else {
      pushLines(run, index);
    }
    index = end;
  }
  return segments;
}

export function countChanges(files: FileSection[]): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const file of files)
    for (const hunk of file.hunks)
      for (const line of hunk.lines) {
        if (line.kind === "add") added += 1;
        else if (line.kind === "delete") deleted += 1;
      }
  return { added, deleted };
}
