import { describe, expect, it } from "vitest";

import { execution } from "../../test/supervision";
import { bytes, cpu, duration, runResult, silenceText, triggerText, unexpected } from "./format";

describe("supervision formatting", () => {
  it("writes durations compactly", () => {
    expect(duration(0)).toBe("0 s");
    expect(duration(59_400)).toBe("59 s");
    expect(duration(90_000)).toBe("1 min 30 s");
    expect(duration(3_600_000)).toBe("1 h");
    expect(duration(3 * 86_400_000)).toBe("3 d");
    expect(duration(null)).toBe("—");
  });

  it("never shows a missing measurement as zero", () => {
    expect(cpu(null)).toBe("—");
    expect(bytes(null)).toBe("—");
    expect(cpu(0)).toBe("0.0%");
    expect(cpu(250)).toBe("250%");
    expect(bytes(512 * 1024)).toBe("512 KiB");
    expect(bytes(3 * 1024 ** 3)).toBe("3.00 GiB");
  });

  it("tells a stop by the user from a crash", () => {
    const stopped = execution({ state: "exited", stop_reason: "user_stop", exit_code: 1 });
    const crashed = execution({ state: "exited", stop_reason: "process_exit", exit_code: 3 });
    const clean = execution({ state: "exited", stop_reason: "process_exit", exit_code: 0 });
    const killed = execution({ state: "exited", stop_reason: "process_exit", exit_signal: "SIGKILL" });
    expect(runResult(stopped)).toBe("Stopped by you (code 1)");
    expect(unexpected(stopped)).toBe(false);
    expect(runResult(crashed)).toBe("Exited with code 3");
    expect(unexpected(crashed)).toBe(true);
    expect(unexpected(clean)).toBe(false);
    expect(runResult(killed)).toBe("Exited with signal SIGKILL");
    expect(unexpected(killed)).toBe(true);
  });

  it("never invents an exit code for an interrupted run", () => {
    const interrupted = execution({ state: "interrupted", stop_reason: "daemon_lost" });
    expect(runResult(interrupted)).toBe("Ended while Agent Bridge was stopped; no exit code");
    expect(runResult(execution({ state: "failed", error: "not found" }))).toBe("Could not start: not found");
  });

  it("describes rules and thresholds", () => {
    expect(triggerText({ type: "cpu_above", percent: 150, seconds: 30 })).toBe("CPU above 150% for 30 s");
    expect(triggerText({ type: "memory_above", mib: 2048, seconds: 120 })).toBe(
      "Memory above 2048 MiB for 2 min",
    );
    expect(silenceText(30)).toBe("30 seconds");
    expect(silenceText(60)).toBe("1 minute");
    expect(silenceText(900)).toBe("15 minutes");
  });
});
