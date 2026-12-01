import { createServer } from "node:http";

const REPO = "OmegaMc1331/agent-bridge";

export async function startServer() {
  const state = {
    releases: [],
    requests: [],
    apiFault: null,
    assetFaults: new Map(),
    held: [],
    gates: [],
    openers: [],
  };

  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    state.requests.push(path);
    handle(path, request, response).catch((error) => {
      response.writeHead(500);
      response.end(String(error));
    });
  });

  function release(tag) {
    return state.releases.find((candidate) => candidate.tag === tag && !candidate.draft);
  }

  function latest() {
    return state.releases.find((candidate) => !candidate.draft && !candidate.prerelease);
  }

  function describe(found, base) {
    return {
      url: `${base}/api/repos/${REPO}/releases/1`,
      html_url: `${base}/${REPO}/releases/tag/${found.tag}`,
      id: 1,
      author: { login: "maintainer", id: 1, type: "User", site_admin: false },
      tag_name: found.tag,
      target_commitish: "main",
      name: `Agent Bridge ${found.tag} — test`,
      draft: Boolean(found.draft),
      prerelease: Boolean(found.prerelease),
      assets: [...found.assets.keys()].map((name, index) => ({
        id: index + 1,
        name,
        label: "",
        uploader: { login: "github-actions[bot]", id: 2 },
        size: found.assets.get(name).length,
        browser_download_url: `${base}/${REPO}/releases/download/${found.tag}/${name}`,
      })),
      body: 'Notes mention "tag_name": "v9.9.9", "draft": true and "name": "agent-bridge-evil.tar.gz".',
    };
  }

  function json(response, status, value, pretty) {
    const body = JSON.stringify(value, null, pretty ? 2 : 0);
    response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    response.end(body);
  }

  async function pass(kind, name) {
    const index = state.gates.findIndex((gate) => gate.kind === kind && (gate.name === undefined || gate.name === name));
    if (index >= 0) {
      const [gate] = state.gates.splice(index, 1);
      gate.arrive();
      await gate.opened;
    }
  }

  async function handle(path, request, response) {
    const base = `http://127.0.0.1:${server.address().port}`;
    const api = `/api/repos/${REPO}/releases/`;
    if (path.startsWith(api)) {
      await pass("api");
      if (state.apiFault) {
        const fault = state.apiFault;
        response.writeHead(fault.status, fault.headers ?? {});
        response.end(fault.body ?? "");
        return;
      }
      const rest = path.slice(api.length);
      const found = rest === "latest" ? latest() : rest.startsWith("tags/") ? release(rest.slice(5)) : null;
      if (!found) {
        json(response, 404, { message: "Not Found", status: "404" });
        return;
      }
      json(response, 200, describe(found, base), state.prettyJson);
      return;
    }
    if (path === `/${REPO}/releases/latest`) {
      const found = latest();
      response.writeHead(302, {
        location: found ? `${base}/${REPO}/releases/tag/${found.tag}` : `${base}/${REPO}/releases`,
      });
      response.end();
      return;
    }
    const download = `/${REPO}/releases/download/`;
    if (path.startsWith(download)) {
      const [tag, name] = path.slice(download.length).split("/");
      response.writeHead(302, { location: `${base}/release-assets/${tag}/${name}` });
      response.end();
      return;
    }
    if (path.startsWith("/release-assets/")) {
      const [tag, name] = path.slice("/release-assets/".length).split("/");
      await pass("asset", name);
      const found = state.releases.find((candidate) => candidate.tag === tag);
      const data = found?.assets.get(name);
      const fault = state.assetFaults.get(name);
      if (fault?.status) {
        response.writeHead(fault.status);
        response.end("failure");
        return;
      }
      if (!data) {
        response.writeHead(404);
        response.end("Not Found");
        return;
      }
      if (fault?.hold) {
        response.writeHead(200, { "content-length": data.length });
        response.write(data.subarray(0, Math.min(1024, Math.floor(data.length / 2))));
        state.held.push(response);
        return;
      }
      if (fault?.truncate) {
        response.writeHead(200, { "content-length": data.length });
        response.write(data.subarray(0, Math.floor(data.length / 2)), () => {
          response.socket.destroy();
        });
        return;
      }
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": data.length,
      });
      response.end(data);
      return;
    }
    response.writeHead(404);
    response.end("Not Found");
  }

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    state,
    reset() {
      state.releases = [];
      state.requests = [];
      state.apiFault = null;
      state.assetFaults = new Map();
      state.prettyJson = false;
      state.gates = [];
      for (const open of state.openers.splice(0)) {
        open();
      }
      for (const held of state.held.splice(0)) {
        held.socket.destroy();
      }
    },
    gate(kind, name) {
      let arrive;
      let open;
      const reached = new Promise((resolve) => (arrive = resolve));
      const opened = new Promise((resolve) => (open = resolve));
      state.gates.push({ kind, name, arrive, opened });
      state.openers.push(open);
      return { reached, open };
    },
    publish(tag, assets, options = {}) {
      state.releases.unshift({ tag, assets: new Map(Object.entries(assets)), ...options });
    },
    downloads() {
      return state.requests.filter((path) => path.startsWith("/release-assets/")).map((path) => path.split("/").pop());
    },
    close() {
      state.gates = [];
      for (const open of state.openers.splice(0)) {
        open();
      }
      for (const held of state.held.splice(0)) {
        held.socket.destroy();
      }
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
