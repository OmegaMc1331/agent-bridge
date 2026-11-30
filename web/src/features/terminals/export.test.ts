import { describe, expect, it } from "vitest";

import { exportFileName } from "./ExportDialog";

describe("export file names", () => {
  const when = new Date(2026, 10, 30, 9, 5);

  it("keep a readable, safe part of the session name and the date", () => {
    expect(exportFileName("Refactor auth", "text", when)).toBe("Refactor-auth-2026-11-30-0905.txt");
    expect(exportFileName("Café: fix / deploy", "ansi", when)).toBe("Cafe-fix-deploy-2026-11-30-0905.ansi");
    expect(exportFileName("../../etc/passwd", "text", when)).toBe("etc-passwd-2026-11-30-0905.txt");
    expect(exportFileName('<script>"x"</script>', "text", when)).toBe("script-x-script-2026-11-30-0905.txt");
  });

  it("fall back to a generic name and stay short", () => {
    expect(exportFileName("漢字 🙂", "text", when)).toBe("session-2026-11-30-0905.txt");
    expect(exportFileName("...", "text", when)).toBe("session-2026-11-30-0905.txt");
    const long = exportFileName("a".repeat(200), "text", when);
    expect(long).toBe(`${"a".repeat(60)}-2026-11-30-0905.txt`);
  });
});
