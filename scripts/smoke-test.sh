#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "usage: $0 <agent-bridge binary> [port] [expected version] [expected index.html]" >&2
  exit 2
fi
binary="$1"
port="${2:-47432}"
expected_version="${3:-}"
expected_index="${4:-}"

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
  MINGW* | MSYS* | CYGWIN*)
    echo "DLLs:"
    ldd "$binary"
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
if [ -n "$expected_index" ]; then
  curl -fsS "http://127.0.0.1:${port}/" -o "$work/index.html"
  if ! cmp -s "$work/index.html" "$expected_index"; then
    echo "The embedded interface is not the build in $expected_index" >&2
    exit 1
  fi
  for asset in $(grep -Eo 'assets/[^"]+\.(js|css)' "$work/index.html"); do
    curl -fsS "http://127.0.0.1:${port}/${asset}" -o "$work/asset"
    if ! cmp -s "$work/asset" "$(dirname "$expected_index")/${asset}"; then
      echo "The embedded $asset differs from the build" >&2
      exit 1
    fi
  done
  echo "The embedded interface is the build in $(dirname "$expected_index")."
fi

# `agent-bridge` without a command opens the browser through the system's opener. On Linux that
# is `xdg-open` looked up on PATH, so a stand-in records what it was asked to open; with no
# opener at all, the sign-in link must be printed instead.
if [ "$system" = Linux ]; then
  mkdir -p "$work/opener" "$work/no-opener"
  cat > "$work/opener/xdg-open" <<'EOF'
#!/bin/sh
printf '%s\n' "$1" > "$OPENED"
EOF
  chmod +x "$work/opener/xdg-open"
  env -i HOME="$HOME" PATH="$work/opener:/usr/bin:/bin" AGENT_BRIDGE_HOME="$AGENT_BRIDGE_HOME" \
    OPENED="$work/opened" "$binary" --port "$port"
  for _ in $(seq 50); do
    [ -s "$work/opened" ] && break
    sleep 0.1
  done
  grep -Eq "^http://localhost:${port}/#launch=[0-9a-f]+$" "$work/opened"
  echo "agent-bridge handed a sign-in link to xdg-open."
  fallback="$(env -i HOME="$HOME" PATH="$work/no-opener" AGENT_BRIDGE_HOME="$AGENT_BRIDGE_HOME" "$binary" --port "$port" 2>&1)"
  echo "$fallback" | sed -E 's/#launch=[0-9a-f]+/#launch=…/'
  echo "$fallback" | grep -Eq "http://localhost:${port}/#launch=[0-9a-f]+"
  echo "Without an opener, agent-bridge printed the sign-in link."
elif [ -z "${CI:-}" ] && [ -z "${AGENT_BRIDGE_SMOKE_BROWSER:-}" ]; then
  echo "Skipped opening the default browser outside CI (set AGENT_BRIDGE_SMOKE_BROWSER=1 to run it)."
else
  # On Windows and macOS the system opens the default browser, which loads the interface and
  # signs in with the one-time link; the daemon logs each sign-in (never the link itself).
  case "$system" in
    Darwin) env -i HOME="$HOME" PATH=/usr/bin:/bin AGENT_BRIDGE_HOME="$AGENT_BRIDGE_HOME" "$binary" --port "$port" ;;
    *) "$binary" --port "$port" ;;
  esac
  signed_in=""
  for _ in $(seq 240); do
    if grep -rqs "a browser signed in with a one-time link" "$AGENT_BRIDGE_HOME/logs"; then
      signed_in=yes
      break
    fi
    sleep 0.25
  done
  if [ -z "$signed_in" ]; then
    echo "No browser signed in within 60 seconds. Browser processes:" >&2
    case "$system" in
      Darwin) pgrep -lf -i 'safari|chrome|firefox' >&2 || true ;;
      *) tasklist 2>/dev/null | grep -i -E 'msedge|chrome|firefox' >&2 || true ;;
    esac
    exit 1
  fi
  echo "agent-bridge opened the default browser, which loaded the interface and signed in."
fi

run stop --yes
if run status > /dev/null; then
  echo "Agent Bridge is still running after stop" >&2
  exit 1
fi
echo "Smoke test passed."
