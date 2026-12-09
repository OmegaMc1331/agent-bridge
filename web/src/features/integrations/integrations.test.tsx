import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../api/client";
import {
  type AgentProfile,
  DEFAULT_PREFERENCES,
  type IntegrationDetail,
  type IntegrationToken,
  type IntegrationView,
  type Project,
} from "../../api/types";
import { useApp } from "../../stores/app";
import { useIntegrations } from "../../stores/integrations";
import { resetSupervision } from "../../stores/supervision";
import { session } from "../../test/git";
import { accessibilityViolations, overview, row } from "../../test/supervision";
import { ExportProfileDialog, ImportProfileDialog, ReviewProfileDialog } from "../agents/ProfileTransfer";
import { SupervisionView } from "../supervision/SupervisionView";
import { IntegrationsSettings } from "./IntegrationsSettings";
import { TokensSettings } from "./TokensSettings";

const SECRET = `abt_0123456789abcdef_${"9".repeat(64)}`;

function integration(overrides: Partial<IntegrationView> = {}): IntegrationView {
  return {
    id: "claude-code",
    name: "Claude Code",
    version: "1.0.0",
    description: "Reports turns, input requests and approval requests of Claude Code through its hooks.",
    type: "builtin_adapter",
    adapter: true,
    agent: "Claude Code",
    stability: "stable",
    status: "disabled",
    enabled: false,
    protocol_version: "1.0",
    tested_versions: "2.1.337, 2.1.339",
    tested_platforms: "Windows 11",
    capabilities: ["turn_started", "turn_completed", "approval_requested", "turn_failed"],
    observed_capabilities: ["turn_started", "turn_completed", "approval_requested"],
    requested_permissions: ["agent-events:write"],
    granted_permissions: [],
    registered_at: null,
    updated_at: null,
    last_error: null,
    ...overrides,
  };
}

function detail(overrides: Partial<IntegrationDetail> = {}): IntegrationDetail {
  return {
    ...integration(),
    capability_matrix: [
      { event: "turn_started", supported: true, source: "UserPromptSubmit hook", observed: true },
      { event: "approval_requested", supported: true, source: "PermissionRequest hook", observed: true },
      { event: "turn_failed", supported: true, source: "StopFailure hook", observed: false },
      { event: "turn_interrupted", supported: false, source: "", observed: false },
    ],
    mechanism: "Sessions launched by Agent Bridge get --settings with a file of hooks.",
    changes: ["Agent Bridge writes /data/adapters/claude-code/settings.json"],
    data_received: "The hook command receives the JSON Claude Code gives every hook.",
    data_sent: "Only the kind of event is sent to Agent Bridge.",
    conflicts: [],
    disable_steps: "Turn it off here; Agent Bridge removes the file it wrote.",
    limitations: "Qualified with the Windows build of Claude Code only.",
    profiles: [],
    ...overrides,
  };
}

function token(overrides: Partial<IntegrationToken> = {}): IntegrationToken {
  return {
    id: "0123456789abcdef",
    name: "Status bar",
    scopes: ["sessions:read"],
    resources: { kind: "all" },
    created_at: 1_000,
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    state: "active",
    ...overrides,
  };
}

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "imported",
    name: "Imported agent",
    command: "agent",
    args: ["--fast"],
    env: { API_URL: null },
    created_at: 1,
    updated_at: 1,
    availability: { status: "available", path: "/usr/bin/agent", kind: "native", message: null },
    inherited_overrides: [],
    adapter: null,
    verified: false,
    ...overrides,
  };
}

beforeEach(() => {
  useIntegrations.setState({ integrations: [], tokens: [], scopes: [], loaded: false });
  useApp.setState({
    projects: [{ id: "p-1", name: "Sendroom" } as Project],
    preferences: DEFAULT_PREFERENCES,
  });
  vi.spyOn(api.integrations, "list").mockResolvedValue([integration()]);
  vi.spyOn(api.tokens, "list").mockResolvedValue([]);
  vi.spyOn(api.tokens, "scopes").mockResolvedValue([
    { scope: "sessions:read", description: "Read sessions", grantable: true },
    { scope: "events:read", description: "Read events", grantable: true },
    { scope: "agent-events:write", description: "Report agent events", grantable: false },
  ]);
});

afterEach(() => vi.restoreAllMocks());

describe("the integrations settings", () => {
  it("shows what an adapter does and turns it on only after confirmation", async () => {
    const user = userEvent.setup();
    vi.spyOn(api.integrations, "get").mockResolvedValue(detail());
    const enable = vi
      .spyOn(api.integrations, "enable")
      .mockResolvedValue(integration({ status: "enabled", enabled: true }));
    const { container } = render(<IntegrationsSettings />);
    const row = await screen.findByTestId("integration-row");
    expect(within(row).getByText("Off")).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: /Claude Code/ }));
    const details = await screen.findByTestId("integration-details");
    expect(
      within(row).getByText(/tested with Claude Code 2\.1\.337, 2\.1\.339 on Windows 11/),
    ).toBeInTheDocument();
    expect(within(details).getByText("approval_requested")).toBeInTheDocument();
    expect(within(details).getByText("turn_interrupted")).toBeInTheDocument();
    const notSeen = within(details).getByText("Not yet seen").nextElementSibling as HTMLElement;
    expect(within(notSeen).getByText("turn_failed")).toBeInTheDocument();
    expect(within(notSeen).queryByText("turn_started")).toBeNull();
    expect(
      within(details).getByText("Qualified with the Windows build of Claude Code only."),
    ).toBeInTheDocument();
    expect(within(details).getByText(/Only the kind of event/)).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);

    await user.click(within(details).getByRole("button", { name: "Turn on…" }));
    const dialog = await screen.findByRole("dialog", { name: "Turn on Claude Code?" });
    expect(within(dialog).getByText(/settings\.json/)).toBeInTheDocument();
    expect(enable).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(enable).toHaveBeenCalledWith("claude-code"));
  });

  it("refuses to turn on an adapter that conflicts with the agent's settings", async () => {
    const user = userEvent.setup();
    vi.spyOn(api.integrations, "list").mockResolvedValue([integration({ id: "codex", name: "Codex" })]);
    vi.spyOn(api.integrations, "get").mockResolvedValue(
      detail({ id: "codex", name: "Codex", conflicts: ["config.toml sets a notify program"] }),
    );
    render(<IntegrationsSettings />);
    await user.click(await screen.findByRole("button", { name: /Codex/ }));
    const details = await screen.findByTestId("integration-details");
    expect(within(details).getByText("config.toml sets a notify program")).toBeInTheDocument();
    expect(within(details).getByRole("button", { name: "Turn on…" })).toBeDisabled();
  });
});

describe("the API tokens settings", () => {
  it("shows a new token once and never lists it again", async () => {
    const user = userEvent.setup();
    const create = vi.spyOn(api.tokens, "create").mockResolvedValue({ token: token(), secret: SECRET });
    const { container } = render(<TokensSettings />);
    await screen.findByText("No token yet.");
    expect(await accessibilityViolations(container)).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Create token" }));
    const dialog = await screen.findByRole("dialog", { name: "Create an integration token" });
    expect(within(dialog).queryByText("agent-events:write")).toBeNull();
    await user.type(within(dialog).getByRole("textbox", { name: "Name" }), "Status bar");
    await user.click(within(dialog).getByRole("radio", { name: "Only these projects" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Sendroom" }));
    await user.click(within(dialog).getByRole("button", { name: "Create token" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: "Status bar",
        scopes: ["sessions:read", "events:read"],
        resources: { kind: "projects", ids: ["p-1"] },
        expires_in_days: 90,
      }),
    );
    const shown = await screen.findByRole("dialog", { name: "Copy your token now" });
    expect(within(shown).getByRole("textbox", { name: "Token" })).toHaveValue(SECRET);
    await user.click(within(shown).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.body.innerHTML).not.toContain(SECRET));
  });

  it("asks before revoking a token", async () => {
    const user = userEvent.setup();
    vi.spyOn(api.tokens, "list").mockResolvedValue([token()]);
    const revoke = vi.spyOn(api.tokens, "revoke").mockResolvedValue(token({ state: "revoked" }));
    render(<TokensSettings />);
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(revoke).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "Revoke Status bar?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("0123456789abcdef"));
  });
});

describe("portable profiles", () => {
  it("previews an import with its warnings before importing it unreviewed", async () => {
    const user = userEvent.setup();
    const preview = vi.spyOn(api.agents, "previewImport").mockResolvedValue({
      name: "Shared agent",
      program: "agent",
      args: ["--fast"],
      environment: ["API_URL", "API_KEY"],
      values_to_set: ["API_KEY"],
      adapter: null,
      resolved_program: null,
      warnings: ["agent was not found on this computer"],
    });
    const imported = vi.spyOn(api.agents, "importProfile").mockResolvedValue(profile());
    vi.spyOn(useApp.getState(), "refreshProfiles").mockResolvedValue();
    const { container } = render(<ImportProfileDialog onClose={() => undefined} />);
    const file = new File(
      [JSON.stringify({ format_version: 1, name: "Shared agent", program: "agent", args: ["--fast"] })],
      "shared.json",
      { type: "application/json" },
    );
    await user.upload(screen.getByLabelText("Profile file"), file);
    const summary = await screen.findByTestId("import-preview");
    expect(preview).toHaveBeenCalled();
    expect(within(summary).getByText("Not found on this computer")).toBeInTheDocument();
    expect(within(summary).getByText("agent was not found on this computer")).toBeInTheDocument();
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(imported).toHaveBeenCalled());
  });

  it("shows the portable file exactly as saved, with no argument and no value", async () => {
    const portable = {
      format_version: 1,
      name: "Imported agent",
      program: "agent",
      args: [],
      environment: { API_URL: null },
      adapter: null,
    };
    const text = `${JSON.stringify(portable, null, 2)}\n`;
    const exported = vi.spyOn(api.agents, "exportProfile").mockResolvedValue({
      mode: "portable",
      profile: portable,
      text,
      warnings: ["1 argument is left out."],
    });
    const custom = vi.spyOn(api.agents, "exportCustom");
    const { container } = render(
      <ExportProfileDialog profile={profile({ verified: true })} onClose={() => undefined} />,
    );
    expect(await screen.findByText("1 argument is left out.")).toBeInTheDocument();
    expect(screen.getByLabelText("File contents").textContent).toBe(text);
    expect(screen.queryByTestId("export-choices")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save file" })).toBeEnabled();
    expect(exported).toHaveBeenCalledWith("imported");
    expect(custom).not.toHaveBeenCalled();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("shares in a custom export only what is picked, after confirmation", async () => {
    const user = userEvent.setup();
    vi.spyOn(api.agents, "exportProfile").mockResolvedValue({
      mode: "portable",
      profile: {
        format_version: 1,
        name: "Imported agent",
        program: "agent",
        args: [],
        environment: {},
        adapter: null,
      },
      text: "{}\n",
      warnings: [],
    });
    const custom = vi.spyOn(api.agents, "exportCustom").mockImplementation(async (_id, selection) => ({
      mode: "custom",
      profile: {
        format_version: 1,
        name: "Imported agent",
        program: "agent",
        args: [],
        environment: {},
        adapter: null,
      },
      text: `custom ${JSON.stringify(selection)}\n`,
      warnings: [],
    }));
    const { container } = render(
      <ExportProfileDialog profile={profile({ verified: true })} onClose={() => undefined} />,
    );
    await user.click(await screen.findByRole("radio", { name: /Custom/ }));
    const choices = await screen.findByTestId("export-choices");
    expect(within(choices).getByRole("checkbox", { name: "--fast" })).not.toBeChecked();
    expect(within(choices).getByRole("combobox", { name: "What to share of API_URL" })).toHaveValue("name");
    await waitFor(() =>
      expect(custom).toHaveBeenLastCalledWith("imported", {
        args: [],
        values: [],
        omit: [],
        program_path: false,
        without_adapter: false,
      }),
    );
    await user.click(within(choices).getByRole("checkbox", { name: "--fast" }));
    await user.selectOptions(
      within(choices).getByRole("combobox", { name: "What to share of API_URL" }),
      "value",
    );
    await waitFor(() =>
      expect(custom).toHaveBeenLastCalledWith("imported", {
        args: [0],
        values: ["API_URL"],
        omit: [],
        program_path: false,
        without_adapter: false,
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("File contents").textContent).toBe(
        `custom ${JSON.stringify({ args: [0], values: ["API_URL"], omit: [], program_path: false, without_adapter: false })}\n`,
      ),
    );
    const save = screen.getByRole("button", { name: "Save file" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I checked the file above/ }));
    expect(save).toBeEnabled();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("allows an imported profile only after review", async () => {
    const user = userEvent.setup();
    const verify = vi.spyOn(api.agents, "verify").mockResolvedValue(profile({ verified: true }));
    vi.spyOn(useApp.getState(), "refreshProfiles").mockResolvedValue();
    render(<ReviewProfileDialog profile={profile()} onClose={() => undefined} />);
    expect(screen.getByText("/usr/bin/agent")).toBeInTheDocument();
    expect(screen.getByText("API_URL")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Allow this profile" }));
    await waitFor(() => expect(verify).toHaveBeenCalledWith("imported", 1));
  });
});

describe("the reported agent state", () => {
  beforeEach(() => {
    resetSupervision();
    useApp.setState({ sessions: { "s-1": session("s-1", { name: "Builder" }) } });
    vi.spyOn(api.supervision, "executions").mockResolvedValue([]);
    vi.spyOn(api.supervision, "metrics").mockResolvedValue({
      session_id: "s-1",
      execution_id: null,
      range: "5m",
      enabled: false,
      latest: null,
      reason: null,
      interval_ms: 2000,
      points: [],
    });
  });

  it("is shown as the adapter's report, with its age, and never offers to approve", async () => {
    const now = Date.now();
    vi.spyOn(api.supervision, "overview").mockResolvedValue(
      overview([
        row({
          session_id: "s-1",
          agent_state: "waiting_for_approval",
          agent: {
            state: "waiting_for_approval",
            source: "adapter",
            adapter: "claude-code",
            execution_id: "x-1",
            last_event: "approval_requested",
            received_at: now - 1_000,
            reported_at: now - 1_000,
            valid_until: now + 900_000,
            freshness: "fresh",
          },
        }),
      ]),
    );
    useIntegrations.setState({ integrations: [integration()], loaded: true });
    const { container } = render(<SupervisionView />);
    const cell = await screen.findByTestId("agent-state");
    expect(within(cell).getByText("Waiting for approval")).toBeInTheDocument();
    expect(within(cell).getByText("via Claude Code")).toBeInTheDocument();
    expect(cell.getAttribute("title")).toMatch(/Reported by the Claude Code adapter.*does not check it/);
    useIntegrations.setState({ integrations: [integration({ name: "Claude Code adapter" })] });
    await waitFor(() =>
      expect(cell.getAttribute("title")).toMatch(/^Reported by the Claude Code adapter just now\./),
    );
    expect(screen.queryByRole("button", { name: /approve|allow|accept/i })).toBeNull();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("says when the report is old", async () => {
    const now = Date.now();
    vi.spyOn(api.supervision, "overview").mockResolvedValue(
      overview([
        row({
          session_id: "s-1",
          agent_state: "turn_running",
          agent: {
            state: "turn_running",
            source: "adapter",
            adapter: "claude-code",
            execution_id: "x-1",
            last_event: "turn_started",
            received_at: now - 1_200_000,
            reported_at: null,
            valid_until: now - 300_000,
            freshness: "stale",
          },
        }),
      ]),
    );
    useIntegrations.setState({ integrations: [integration()], loaded: true });
    render(<SupervisionView />);
    const cell = await screen.findByTestId("agent-state");
    expect(within(cell).getByText("no recent report")).toBeInTheDocument();
    expect(cell.getAttribute("title")).toMatch(/may be out of date/);
  });
});
