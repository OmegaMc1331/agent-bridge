#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "usage: $0 <agent-bridge binary> [port] [expected version]" >&2
  exit 2
fi
binary="$1"
port="${2:-47432}"
expected_version="${3:-}"

work="${RUNNER_TEMP:-$(mktemp -d)}/agent-bridge-smoke-$$"
mkdir -p "$work"
export AGENT_BRIDGE_HOME="$work/data"

system="$(uname -s)"
case "$system" in
  Linux)
    echo "Shared libraries:"
    ldd "$binary"
    ;;
  Darwin)
    echo "Shared libraries:"
    otool -L "$binary"
    ;;
esac

run() {
  case "$system" in
    Linux | Darwin)
      env -i HOME="$HOME" PATH=/usr/bin:/bin AGENT_BRIDGE_HOME="$AGENT_BRIDGE_HOME" "$binary" "$@"
      ;;
    *)
      "$binary" "$@"
      ;;
  esac
}

case "$system" in
  Linux | Darwin)
    echo "Tools on the stripped PATH:"
    env -i PATH=/usr/bin:/bin sh -c 'for tool in cargo rustc node npm; do printf "  %s: %s\n" "$tool" "$(command -v "$tool" || echo absent)"; done'
    ;;
esac

version="$(run --version)"
echo "$version"
if [ -n "$expected_version" ] && [ "$version" != "agent-bridge $expected_version" ]; then
  echo "expected version $expected_version" >&2
  exit 1
fi

run start --port "$port"
run status --json | tee "$work/status.json"
grep -q '"running":true' "$work/status.json"
curl -fsS "http://127.0.0.1:${port}/api/v1/health"
echo
curl -fsS "http://127.0.0.1:${port}/" | grep -q '<div id="root">'
echo "The web interface is served."
run stop --yes
if run status > /dev/null; then
  echo "Agent Bridge is still running after stop" >&2
  exit 1
fi
echo "Smoke test passed."
