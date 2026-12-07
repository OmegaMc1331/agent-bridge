# A custom adapter

This folder holds a complete adapter for a made-up agent:

- `manifest.json` describes the adapter to Agent Bridge: its id, the
  protocol version it speaks, the permission it needs and the events it
  reports.
- `agent.mjs` is a synthetic agent that behaves the same way every time. It
  reports its turns, its questions and its approval requests with plain
  `fetch` calls, as any adapter can. It never reads files, runs commands or
  calls a model.
- `check.mjs` runs the whole example against a real Agent Bridge in a
  temporary folder; CI runs it on every change.

## Try it

```sh
agent-bridge integrations add examples/custom-adapter/manifest.json
agent-bridge integrations inspect example-agent
agent-bridge integrations enable example-agent
```

Then, in Settings → Agents, add a profile that runs
`node path/to/examples/custom-adapter/agent.mjs` and choose
**Example agent adapter** as its adapter. Start a session with it, type a
request containing "deploy", and watch the agent column of the supervision
view: it shows what the agent reports (waiting for approval, then turn
completed), marked as reported by the adapter.

Turn it off with `agent-bridge integrations disable example-agent`, and
remove it with `agent-bridge integrations remove example-agent`.

See `docs/developing-an-adapter.md` for the protocol.
