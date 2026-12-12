// Checks, against a running build, the boundaries a local web service needs: loopback only, the Host and
// Origin checks, a token on every protected route and socket, and the security headers.
//   node scripts/security-probe.mjs <agent-bridge> [--out <file.json>]
// It starts a daemon on a new data folder, probes it with raw requests and stops it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const [bin] = positionals;
if (!bin) throw new Error("usage: node scripts/security-probe.mjs <agent-bridge> [--out <file.json>]");

const home = mkdtempSync(join(tmpdir(), "ab-security-"));
const env = { ...process.env, AGENT_BRIDGE_HOME: join(home, "data") };
delete env.AGENT_BRIDGE_PORT;
const port = await new Promise((done) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address();
    probe.close(() => done(free));
  });
});
const started = spawnSync(bin, ["start", "--port", String(port)], { env, encoding: "utf8" });
if (started.status !== 0) throw new Error(started.stdout + started.stderr);
const { token } = JSON.parse(readFileSync(join(home, "data", "daemon.json"), "utf8"));

/** Sends one raw HTTP/1.1 request and returns the status line and headers. */
function raw(lines, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = connect({ host, port }, () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
    let data = "";
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("data", (chunk) => {
      data += chunk.toString("latin1");
      if (data.includes("\r\n\r\n")) socket.end();
    });
    socket.on("error", (error) => resolve({ error: error.code ?? String(error) }));
    socket.on("close", () => {
      const [head] = data.split("\r\n\r\n");
      const [statusLine, ...headerLines] = (head ?? "").split("\r\n");
      const headers = Object.fromEntries(
        headerLines.map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]),
      );
      resolve({ status: Number(statusLine?.split(" ")[1] ?? 0), headers });
    });
  });
}
const get = (path, extra = [], host = `127.0.0.1:${port}`) => raw([`GET ${path} HTTP/1.1`, `Host: ${host}`, "Connection: close", ...extra]);
const upgrade = (path, extra = []) =>
  get(path, ["Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...extra]);

const checks = [];
function check(name, actual, expected) {
  checks.push({ name, actual, expected, passed: expected(actual) });
}
const status = (code) => (response) => response.status === code;

const page = await get("/");
check("the page carries a strict Content Security Policy", page.headers["content-security-policy"], (csp) =>
  Boolean(csp) && csp.includes("default-src 'none'") && csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'") && !/script-src[^;]*unsafe/.test(csp));
for (const [name, value] of [
  ["x-content-type-options", "nosniff"],
  ["x-frame-options", "DENY"],
  ["referrer-policy", "no-referrer"],
  ["cross-origin-opener-policy", "same-origin"],
]) {
  check(`the page sends ${name}: ${value}`, page.headers[name], (actual) => actual === value);
}
check("a request addressed to another host name is refused (DNS rebinding)", await get("/api/v1/health", [], `attacker.example:${port}`), status(403));
check("a request with no Host is refused", await raw(["GET /api/v1/health HTTP/1.1", "Connection: close"]), (r) => r.status === 400 || r.status === 403);
check("a cross-origin request is refused even with the token", await get("/api/v1/sessions", [`Authorization: Bearer ${token}`, "Origin: http://attacker.example"]), status(403));
check("a request from another local port is refused", await get("/api/v1/sessions", [`Authorization: Bearer ${token}`, "Origin: http://localhost:3000"]), status(403));
check("the interface API needs a token", await get("/api/v1/sessions"), status(401));
check("a wrong token is refused", await get("/api/v1/sessions", ["Authorization: Bearer 0000"]), status(401));
check("the token works", await get("/api/v1/sessions", [`Authorization: Bearer ${token}`]), status(200));
check("the integration API needs a token", await get("/api/integrations/v1/sessions"), status(401));
check("the event stream of the integration API needs a token", await get("/api/integrations/v1/events/stream", ["Accept: text/event-stream"]), status(401));
check("the event socket refuses a client with no token", await upgrade("/ws/v1/events"), (r) => r.status !== 101);
check("a terminal socket refuses a client with no token", await upgrade("/ws/v1/sessions/00000000-0000-0000-0000-000000000000"), (r) => r.status !== 101);
check("a socket from another origin is refused", await upgrade("/ws/v1/events", ["Origin: http://attacker.example", `Sec-WebSocket-Protocol: agent-bridge.v1, auth.${token}`]), (r) => r.status !== 101);
check("the health check answers without a token", await get("/api/v1/health"), status(200));

const others = Object.values(networkInterfaces()).flat().filter((entry) => entry && !entry.internal && entry.family === "IPv4").map((entry) => entry.address);
for (const address of others.slice(0, 3)) {
  check(`nothing listens on ${address.replace(/\d+$/, "x")}`, await raw([`GET /api/v1/health HTTP/1.1`, `Host: ${address}:${port}`, "Connection: close"], address), (r) => Boolean(r.error));
}

spawnSync(bin, ["stop", "--yes"], { env, encoding: "utf8" });
rmSync(home, { recursive: true, force: true });
const version = spawnSync(bin, ["--version"], { encoding: "utf8" }).stdout.trim();
const result = {
  version,
  platform: `${process.platform}-${process.arch}`,
  checks: checks.map(({ name, actual, passed }) => ({ name, passed, actual: actual?.status ?? actual?.error ?? actual })),
  passed: checks.every((entry) => entry.passed),
};
if (values.out) writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
for (const entry of result.checks) console.log(`${entry.passed ? "ok  " : "FAIL"} ${entry.name} (${JSON.stringify(entry.actual)})`);
console.log(result.passed ? "PASS" : "FAIL");
process.exitCode = result.passed ? 0 : 1;
