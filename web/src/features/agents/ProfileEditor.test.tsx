import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SignedOutScreen } from "../../app/Screens";
import { StatusBadge, exitSummary } from "../sessions/status";
import { envRow, environmentInput, rowsFromProfile } from "./EnvironmentEditor";
import { parseArguments } from "./ProfileEditor";

describe("profile fields", () => {
  it("passes one argument per line verbatim", () => {
    expect(parseArguments("--model\n  gpt with spaces\n\n--flag  \r\n")).toEqual([
      "--model",
      "  gpt with spaces",
      "--flag",
    ]);
  });

  it("keeps stored values hidden and reports invalid variables", () => {
    const stored = rowsFromProfile({ TOKEN: null });
    expect(stored.map((row) => row.value)).toEqual([null]);
    expect(environmentInput([...stored, envRow("B_2", "x=y"), envRow("", "")])).toEqual({
      env: { TOKEN: null, B_2: "x=y" },
      error: null,
    });
    expect(environmentInput([envRow("", "orphan")]).error).toMatch(/Variable 1 needs a name/);
    expect(environmentInput([envRow("1BAD", "x")]).error).toMatch(/not a valid variable name/);
    expect(environmentInput([envRow("A", "1"), envRow("A", "2")]).error).toMatch(/listed twice/);
  });
});

describe("status presentation", () => {
  it("summarizes how a session ended", () => {
    expect(exitSummary({ status: "exited", exit_code: 0, exit_signal: null, error: null })).toBe(
      "Exited with code 0",
    );
    expect(exitSummary({ status: "exited", exit_code: null, exit_signal: "SIGKILL", error: null })).toBe(
      "Exited after signal SIGKILL",
    );
    expect(exitSummary({ status: "failed", exit_code: null, exit_signal: null, error: "not found" })).toBe(
      "not found",
    );
  });

  it("renders status badges and the sign-in screen as text", () => {
    render(
      <>
        <StatusBadge status="interrupted" />
        <SignedOutScreen reason="expired_link" />
      </>,
    );
    expect(screen.getByText("Interrupted")).toBeInTheDocument();
    expect(screen.getByText("This sign-in link has expired")).toBeInTheDocument();
    expect(screen.getByText("agent-bridge open")).toBeInTheDocument();
  });
});
