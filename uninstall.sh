#!/bin/sh
# Agent Bridge uninstaller for Linux and macOS.
# https://github.com/OmegaMc1331/agent-bridge (MIT License)
#
#   curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh

set -u

PATH_MARKER="# Added by the Agent Bridge installer"
nl='
'

install_dir=""
os=""
binary=""
line_open=0
removed=""

usage() {
	cat <<'EOF'
Remove Agent Bridge installed by install.sh. Projects, sessions, settings and
the database are kept.

Usage:
  curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh -s -- [options]
  sh uninstall.sh [options]

Options:
  --install-dir <dir>   Remove Agent Bridge from this directory (default: ~/.local/bin)
  -h, --help            Show this help

AGENT_BRIDGE_INSTALL_DIR can set the directory too.
EOF
}

say() {
	printf '%s\n' "$*"
}

begin() {
	printf '%s... ' "$1"
	line_open=1
}

finish() {
	printf 'OK\n'
	line_open=0
}

die() {
	if [ "$line_open" = 1 ]; then
		printf 'failed\n'
		line_open=0
	fi
	printf 'error: %s\n' "$1" >&2
	shift
	for hint in "$@"; do
		printf '%s\n' "$hint" >&2
	done
	exit 1
}

usage_error() {
	printf 'error: %s\n' "$1" >&2
	printf 'Run the uninstaller with --help to see the options.\n' >&2
	exit 2
}

pretty() {
	case "$1" in
	"$HOME"/*) printf '%s/%s' '~' "${1#"$HOME"/}" ;;
	*) printf '%s' "$1" ;;
	esac
}

parse_args() {
	install_dir="${AGENT_BRIDGE_INSTALL_DIR:-}"
	while [ $# -gt 0 ]; do
		case "$1" in
		--install-dir)
			[ $# -ge 2 ] || usage_error "$1 needs a value"
			install_dir=$2
			shift 2
			;;
		--install-dir=*)
			install_dir=${1#*=}
			shift
			;;
		-h | --help)
			usage
			exit 0
			;;
		*) usage_error "unknown option '$1'" ;;
		esac
	done
	if [ -z "$install_dir" ]; then
		case "${HOME:-}" in
		/*) install_dir="$HOME/.local/bin" ;;
		*) usage_error "HOME is not an absolute path; choose a directory with --install-dir" ;;
		esac
	fi
	case "$install_dir" in
	/*) ;;
	*) usage_error "--install-dir must be an absolute path, not '$install_dir'" ;;
	esac
	case "$install_dir" in
	*"$nl"* | *:*) usage_error "--install-dir cannot contain ':' or a line break" ;;
	esac
	while [ "$install_dir" != / ] && [ "${install_dir%/}" != "$install_dir" ]; do
		install_dir=${install_dir%/}
	done
	binary="$install_dir/agent-bridge"
}

data_dir() {
	if [ -n "${AGENT_BRIDGE_HOME:-}" ]; then
		printf '%s' "$AGENT_BRIDGE_HOME"
	elif [ "$os" = Darwin ]; then
		printf '%s' "$HOME/Library/Application Support/AgentBridge"
	else
		case "${XDG_DATA_HOME:-}" in
		/*) printf '%s' "$XDG_DATA_HOME/agent-bridge" ;;
		*) printf '%s' "$HOME/.local/share/agent-bridge" ;;
		esac
	fi
}

running_pid() {
	resolved="$(cd "$install_dir" 2>/dev/null && pwd -P)/agent-bridge"
	case "$os" in
	Linux)
		for link in /proc/[0-9]*/exe; do
			if [ "$(readlink "$link" 2>/dev/null || true)" = "$resolved" ]; then
				link=${link%/exe}
				printf '%s\n' "${link#/proc/}"
				return
			fi
		done
		;;
	Darwin)
		lsof_tool=$(command -v lsof 2>/dev/null || printf '/usr/sbin/lsof')
		if [ -x "$lsof_tool" ]; then
			"$lsof_tool" -t "$resolved" 2>/dev/null | head -n 1
		fi
		;;
	esac
}

stop_command() {
	case ":${PATH:-}:" in
	*":$install_dir:"*) printf 'agent-bridge stop' ;;
	*) printf '"%s" stop' "$binary" ;;
	esac
}

ensure_not_running() {
	state=$("$binary" status --json 2>/dev/null || true)
	case "$state" in
	*'"running":true'*)
		die "Agent Bridge is currently running." "" \
			"Stop your active sessions and run:" "" "  $(stop_command)" "" "Then run the uninstaller again."
		;;
	*'"running":false'*) ;;
	*)
		die "could not tell whether Agent Bridge is running: '$binary status' failed." \
			"If it is running, stop it with '$(stop_command)', then run the uninstaller again."
		;;
	esac
	pid=$(running_pid)
	if [ -n "$pid" ]; then
		die "Agent Bridge is currently running from $binary (process $pid)." "" \
			"Stop your active sessions and run '$(stop_command)' with the AGENT_BRIDGE_HOME it was" \
			"started with, then run the uninstaller again."
	fi
}

quote_sh() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

quote_fish() {
	printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"
}

remove_line() {
	if [ ! -f "$1" ] || ! grep -Fxq "$2" "$1"; then
		return 0
	fi
	kept=$(mktemp "${TMPDIR:-/tmp}/agent-bridge-uninstall.XXXXXXXXXX") || die "could not create a temporary file."
	grep -Fxv "$2" "$1" >"$kept"
	if cat "$kept" >"$1"; then
		removed="$removed$nl  Removed the PATH setting from $(pretty "$1")"
	else
		say "Could not update $(pretty "$1"); remove this line from it yourself:"
		say "  $2"
	fi
	rm -f "$kept"
}

remove_path_lines() {
	quoted=$(quote_sh "$install_dir")
	sh_line="case \":\${PATH}:\" in *:$quoted:*) ;; *) PATH=$quoted:\"\${PATH}\"; export PATH ;; esac $PATH_MARKER"
	for file in "$HOME/.profile" "$HOME/.bashrc" "$HOME/.bash_profile" "${ZDOTDIR:-$HOME}/.zshrc"; do
		remove_line "$file" "$sh_line"
	done
	fish_file="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/agent-bridge.fish"
	quoted=$(quote_fish "$install_dir")
	remove_line "$fish_file" "if not contains -- $quoted \$PATH; set -gx PATH $quoted \$PATH; end $PATH_MARKER"
	if [ -f "$fish_file" ] && [ ! -s "$fish_file" ]; then
		rm -f "$fish_file"
	fi
}

main() {
	parse_args "$@"
	say "Agent Bridge uninstaller"
	say ""
	os=$(uname -s 2>/dev/null || true)
	uninstalled=0

	if [ -L "$binary" ]; then
		die "$binary is a symbolic link; not removing it."
	fi
	if [ -e "$binary" ]; then
		[ -f "$binary" ] || die "$binary is not a file; not removing it."
		reported=$("$binary" --version 2>/dev/null || true)
		case "$reported" in
		"agent-bridge "*) version=${reported#agent-bridge } ;;
		*) die "$binary does not report an Agent Bridge version; not removing it." ;;
		esac
		ensure_not_running
		begin "Removing $(pretty "$binary")"
		rm -f "$binary" || die "could not remove $binary."
		rm -f "$install_dir/.agent-bridge.new" "$install_dir/.agent-bridge.old"
		finish
		uninstalled=1
	else
		say "Agent Bridge is not installed in $(pretty "$install_dir")."
		other=$(command -v agent-bridge 2>/dev/null || true)
		case "$other" in
		/*) say "An agent-bridge is still at $other; to remove it, run the uninstaller with --install-dir '${other%/*}'." ;;
		esac
	fi

	remove_path_lines
	if [ -n "$removed" ]; then
		say "${removed#"$nl"}"
	fi

	say ""
	if [ "$uninstalled" = 1 ]; then
		say "Agent Bridge $version was uninstalled."
		say ""
	fi
	data=$(data_dir)
	say "Projects, sessions, settings and the database are kept in $(pretty "$data")."
	say "Delete that folder yourself if you no longer need them."
}

main "$@"
