#!/bin/sh
# Install the published release with the documented command, use it, update
# nothing, and uninstall it. Runs on a clean CI machine after publication.
#
#   sh tests/installers/public.sh <expected version> [<latest stable version> [<earlier pre-release>]]
#
# For a pre-release, the second version is the latest stable release: the
# documented command must install it, the pre-release is installed over it only
# when asked for by version, keeping the data, and going back to the stable
# release takes --allow-downgrade and opens the same data. With an earlier
# pre-release (1.0.0-rc.1), that one is installed by version over the stable
# release first and used, the expected one is installed over it, and the
# Antigravity profile, which 1.0.0-rc.2 adds to existing installations, must be
# there afterwards, also once back on the stable release.
set -eu

expected=$1
stable=${2:-$1}
previous=${3:-}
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
asked=""
if [ "$expected" != "$stable" ]; then
	[ "$("$binary" --version)" = "agent-bridge $stable" ] || fail "the documented command did not install the stable $stable"
	"$binary" start --port "$port"
	"$binary" stop --yes
	[ -f "$data/agent-bridge.db" ] || fail "the stable release wrote no database"
	if [ -n "$previous" ]; then
		curl -fsSL "$base/install.sh" | sh -s -- --version "$previous" >/dev/null
		[ "$("$binary" --version)" = "agent-bridge $previous" ] || fail "installing $previous by version failed"
		"$binary" start --port "$port"
		"$binary" stop --yes
	fi
	# The output is read once the installer is done: grep -q would close the pipe
	# on its first match, while the installer still writes.
	said=$(curl -fsSL "$base/install.sh" | sh -s -- --version "$expected")
	printf '%s\n' "$said" | grep -q "is a pre-release" || fail "the installer did not say $expected is a pre-release"
	said=$(curl -fsSL "$base/install.sh" | sh)
	printf '%s\n' "$said" | grep -q "newer than the latest stable release ($stable)" ||
		fail "the documented command did not leave $expected alone"
	asked="--version $expected"
fi
[ "$("$binary" --version)" = "agent-bridge $expected" ] || fail "the installed version is not $expected"
found=$("${SHELL:-/bin/sh}" -ic 'command -v agent-bridge' 2>/dev/null || true)
[ "$found" = "$binary" ] || fail "a new $SHELL does not find agent-bridge on PATH (found '$found')"

"$binary" start --port "$port"
"$binary" status --json | grep -q '"running":true' || fail "agent-bridge did not start"
if [ -n "$previous" ]; then
	"$binary" profiles export antigravity >/dev/null || fail "Antigravity was not added on the way from $previous"
fi
# shellcheck disable=SC2086 # $asked is empty or two words
curl -fsSL "$base/install.sh" | sh -s -- $asked | grep -q "Agent Bridge $expected is already installed" ||
	fail "running the installer again did not report the installed version"
if curl -fsSL "$base/uninstall.sh" | sh; then
	fail "the uninstaller removed a running Agent Bridge"
fi
"$binary" status --json | grep -q '"running":true' || fail "the installers stopped agent-bridge"
"$binary" stop --yes

if [ "$expected" != "$stable" ]; then
	curl -fsSL "$base/install.sh" | sh -s -- --version "$stable" --allow-downgrade
	[ "$("$binary" --version)" = "agent-bridge $stable" ] || fail "going back did not install $stable"
	"$binary" start --port "$port"
	"$binary" status --json | grep -q '"running":true' || fail "$stable did not start on the data $expected used"
	if [ -n "$previous" ]; then
		"$binary" profiles export antigravity >/dev/null || fail "$stable lost the Antigravity profile"
	fi
	"$binary" stop --yes
fi

curl -fsSL "$base/uninstall.sh" | sh
[ ! -e "$binary" ] || fail "the uninstaller left $binary"
[ -f "$data/agent-bridge.db" ] || fail "the uninstaller did not keep $data/agent-bridge.db"
if grep -rqs "Added by the Agent Bridge installer" "$HOME/.profile" "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.zshrc"; then
	fail "the uninstaller left a PATH setting in a startup file"
fi
echo "The published installer and uninstaller work for Agent Bridge $expected${asked:+, installed by version over ${previous:+$previous over }$stable and back}."
