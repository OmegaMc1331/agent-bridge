#!/bin/sh
# Install the published release with the documented command, use it, update
# nothing, and uninstall it. Runs on a clean CI machine after publication.
#
#   sh tests/installers/public.sh <expected version>
set -eu

expected=$1
base=https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main
binary="$HOME/.local/bin/agent-bridge"
port=47811
case "$(uname -s)" in
Darwin) data="$HOME/Library/Application Support/AgentBridge" ;;
*) data="${XDG_DATA_HOME:-$HOME/.local/share}/agent-bridge" ;;
esac

fail() {
	printf 'public install check failed: %s\n' "$1" >&2
	exit 1
}

# The PATH of most runners already has ~/.local/bin, so the installer would leave
# the startup files alone. Without it, the installer changes them and the
# uninstaller must restore them, as on a new machine.
PATH=$(printf '%s\n' "$PATH" | tr ':' '\n' | grep -vx "$HOME/.local/bin" | paste -sd : -)
export PATH

curl -fsSL "$base/install.sh" | sh
[ -x "$binary" ] || fail "$binary was not installed"
[ "$("$binary" --version)" = "agent-bridge $expected" ] || fail "the installed version is not $expected"
found=$("${SHELL:-/bin/sh}" -ic 'command -v agent-bridge' 2>/dev/null || true)
[ "$found" = "$binary" ] || fail "a new $SHELL does not find agent-bridge on PATH (found '$found')"

"$binary" start --port "$port"
"$binary" status --json | grep -q '"running":true' || fail "agent-bridge did not start"
curl -fsSL "$base/install.sh" | sh | grep -q "Agent Bridge $expected is already installed" ||
	fail "running the installer again did not report the installed version"
if curl -fsSL "$base/uninstall.sh" | sh; then
	fail "the uninstaller removed a running Agent Bridge"
fi
"$binary" status --json | grep -q '"running":true' || fail "the installers stopped agent-bridge"
"$binary" stop --yes

curl -fsSL "$base/uninstall.sh" | sh
[ ! -e "$binary" ] || fail "the uninstaller left $binary"
[ -f "$data/agent-bridge.db" ] || fail "the uninstaller did not keep $data/agent-bridge.db"
if grep -rqs "Added by the Agent Bridge installer" "$HOME/.profile" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.zshrc"; then
	fail "the uninstaller left a PATH setting in a startup file"
fi
echo "The published installer and uninstaller work for Agent Bridge $expected."
