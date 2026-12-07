# SDK consumers

Two small programs that read Agent Bridge through its SDKs, each in a
project of its own, as a program written by someone else would:

- `rust/` uses the Rust SDK (`agent-bridge-sdk`).
- `typescript/` uses the TypeScript SDK (`@agent-bridge/sdk`).

Each prints the version of Agent Bridge, the sessions its token can see,
how many events it read, whether the event stream opened and what happens
when it asks for something its token does not allow.

Neither SDK is published to crates.io or npm. A release attaches both
packages, `agent-bridge-sdk-<version>.crate` and
`agent-bridge-sdk-<version>.tgz`, with their checksums; see
[the Rust SDK](../../docs/sdk-rust.md) and
[the TypeScript SDK](../../docs/sdk-typescript.md) for how to install them.

## Check them

```sh
node examples/sdk-consumers/check.mjs path/to/agent-bridge
```

The script packages the Rust SDK with `cargo package` and the TypeScript SDK
with `npm pack`, installs each package in a copy of its consumer in a
temporary folder, type-checks the TypeScript consumer against the
declarations the package ships, starts Agent Bridge with its own data
folder, creates a token that may read sessions and events only, and runs
both consumers with it. It needs Rust, Node.js 20.3 or later, and
`npm ci` and `npm run build` run once in `sdk/typescript`.

## Run them yourself

With Agent Bridge running and a token made by
`agent-bridge token create --name "My program" --scope sessions:read,events:read`:

```sh
export AGENT_BRIDGE_URL=http://127.0.0.1:7432
export AGENT_BRIDGE_TOKEN=...   # the secret printed once by token create
cargo run --manifest-path examples/sdk-consumers/rust/Cargo.toml
```

For the TypeScript consumer, install the package first:

```sh
cd examples/sdk-consumers/typescript
npm install path/to/agent-bridge-sdk-<version>.tgz
node index.mjs
```

Keep the token out of shell history and shared files: read it from a file
only you can read, or from your password manager.
