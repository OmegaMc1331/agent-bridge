import { describe, expect, it } from "vitest";

import { displayPath, foldContext, linesOfFile, parsePatch, sideBySide, unquote } from "./diff";

const MODIFIED = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 3b18e51..a2c4d1f 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,4 +1,5 @@ export function start() {",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  " const d = 5;",
  " const e = 6;",
  "@@ -20,2 +21,2 @@",
  "---- not a header",
  "+++ not a header either",
  " last",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("unified diff parsing", () => {
  it("numbers lines on both sides and keeps hunk boundaries", () => {
    const [file] = parsePatch(MODIFIED);
    expect(file?.status).toBe("modified");
    expect(file?.oldPath).toBe("src/app.ts");
    expect(file?.newPath).toBe("src/app.ts");
    expect(file?.hunks).toHaveLength(2);
    const first = file?.hunks[0];
    expect(first?.section).toBe("export function start() {");
    expect(first?.lines.map((line) => [line.kind, line.old, line.new, line.text])).toEqual([
      ["context", 1, 1, "const a = 1;"],
      ["delete", 2, null, "const b = 2;"],
      ["add", null, 2, "const b = 3;"],
      ["add", null, 3, "const c = 4;"],
      ["context", 3, 4, "const d = 5;"],
      ["context", 4, 5, "const e = 6;"],
    ]);
  });

  it("reads content that looks like headers inside a hunk as content", () => {
    const second = parsePatch(MODIFIED)[0]?.hunks[1];
    expect(second?.lines.map((line) => [line.kind, line.text])).toEqual([
      ["delete", "--- not a header"],
      ["add", "++ not a header either"],
      ["context", "last"],
      ["note", "No newline at end of file"],
    ]);
  });

  it("recognises added, deleted, renamed and binary files", () => {
    const patch = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "index 0000000..e69de29",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+hello",
      "diff --git a/old.txt b/old.txt",
      "deleted file mode 100644",
      "index e69de29..0000000",
      "--- a/old.txt",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "diff --git a/from name.txt b/to name.txt",
      "similarity index 100%",
      "rename from from name.txt",
      "rename to to name.txt",
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
    ].join("\n");
    const files = parsePatch(patch);
    expect(files.map((file) => file.status)).toEqual(["added", "deleted", "renamed", "modified", "modified"]);
    expect(files[0]?.oldPath).toBeNull();
    expect(files[0]?.hunks[0]?.lines[0]).toMatchObject({ kind: "add", new: 1, text: "hello" });
    expect(files[1]?.newPath).toBeNull();
    expect(files[2]).toMatchObject({ oldPath: "from name.txt", newPath: "to name.txt", similarity: 100 });
    expect(files[2] && displayPath(files[2])).toBe("from name.txt → to name.txt");
    expect(files[2]?.hunks).toEqual([]);
    expect(files[3]?.binary).toBe(true);
    expect(files[4]?.modeChange).toBe("100644 → 100755");
  });

  it("decodes quoted paths with escapes and UTF-8 octal bytes", () => {
    expect(unquote('"caf\\303\\251 \\"quoted\\"\\ttab.txt"')).toBe('café "quoted"\ttab.txt');
    expect(unquote("plain.txt")).toBe("plain.txt");
    const [file] = parsePatch(
      [
        'diff --git "a/-dash \\303\\251.txt" "b/-dash \\303\\251.txt"',
        "index 1..2 100644",
        '--- "a/-dash \\303\\251.txt"',
        '+++ "b/-dash \\303\\251.txt"',
        "@@ -1 +1 @@",
        "-a",
        "+b",
      ].join("\n"),
    );
    expect(file?.oldPath).toBe("-dash é.txt");
    expect(file?.newPath).toBe("-dash é.txt");
  });

  it("parses combined diffs of conflicted files", () => {
    const [file] = parsePatch(
      [
        "diff --cc conflict.txt",
        "index 1111111,2222222..0000000",
        "--- a/conflict.txt",
        "+++ b/conflict.txt",
        "@@@ -1,1 -1,1 +1,5 @@@",
        "++<<<<<<< HEAD",
        " +ours",
        "++=======",
        "+ theirs",
        "++>>>>>>> topic",
      ].join("\n"),
    );
    expect(file?.combined).toBe(true);
    expect(file?.oldPath).toBe("conflict.txt");
    const lines = file?.hunks[0]?.lines ?? [];
    expect(lines).toHaveLength(5);
    expect(lines.every((line) => line.kind === "add")).toBe(true);
    expect(lines.map((line) => line.text)).toEqual([
      "<<<<<<< HEAD",
      "ours",
      "=======",
      "theirs",
      ">>>>>>> topic",
    ]);
    expect(lines.map((line) => line.new)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("diff layout", () => {
  it("pairs deletions with additions for side by side display", () => {
    const [file] = parsePatch(MODIFIED);
    const rows = sideBySide(file?.hunks[0]?.lines ?? []);
    expect(rows.map((row) => [row.left?.text ?? null, row.right?.text ?? null])).toEqual([
      ["const a = 1;", "const a = 1;"],
      ["const b = 2;", "const b = 3;"],
      [null, "const c = 4;"],
      ["const d = 5;", "const d = 5;"],
      ["const e = 6;", "const e = 6;"],
    ]);
  });

  it("folds long unchanged runs and unfolds them on request", () => {
    const lines = [
      { kind: "add" as const, text: "start", old: null, new: 1 },
      ...Array.from({ length: 20 }, (_, index) => ({
        kind: "context" as const,
        text: `same ${index}`,
        old: index + 1,
        new: index + 2,
      })),
      { kind: "delete" as const, text: "end", old: 21, new: null },
    ];
    const folded = foldContext(lines, new Set());
    expect(folded.map((segment) => [segment.kind, segment.lines.length])).toEqual([
      ["lines", 4],
      ["fold", 14],
      ["lines", 4],
    ]);
    const start = folded[1]?.start ?? -1;
    expect(foldContext(lines, new Set([start])).map((segment) => segment.kind)).toEqual(["lines"]);
  });

  it("shows an untracked file as added lines", () => {
    expect(linesOfFile("one\ntwo\n").map((line) => [line.kind, line.new, line.text])).toEqual([
      ["add", 1, "one"],
      ["add", 2, "two"],
    ]);
  });
});
