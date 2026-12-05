#!/bin/sh
# Agent Bridge uninstaller for Linux and macOS.
# https://github.com/OmegaMc1331/agent-bridge (MIT License)
#
#   curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/uninstall.sh | sh

set -u

PATH_MARKER="# Added by the Agent Bridge installer"
LOCK_NAME=.agent-bridge-install.lock
JOURNAL_NAME=.agent-bridge-install.journal
TRANSACTIONS_DOC="https://github.com/OmegaMc1331/agent-bridge/blob/main/docs/installer-transactions.md"
nl='
'

program=uninstaller
install_dir=""
verbose=0
os=""
binary=""
phys=""
journal=""
sha_tool=""
dir_lock=""
path_lock=""
lock_problem=""
owner=""
recovery_problem=""
recovered=""
line_open=0
interrupted=""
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

stdout_gone() {
	exec >/dev/null
	printf '\n'
}

say() {
	printf '%s\n' "$*" 2>/dev/null || stdout_gone
}

begin() {
	printf '%s... ' "$1" 2>/dev/null || stdout_gone
	line_open=1
}

finish() {
	printf 'OK\n' 2>/dev/null || stdout_gone
	line_open=0
}

detail() {
	if [ "$verbose" = 1 ]; then
		if [ "$line_open" = 1 ]; then
			printf '\n' 2>/dev/null || stdout_gone
			line_open=0
		fi
		printf '  %s\n' "$*" >&2
	fi
}

die() {
	if [ -n "$interrupted" ]; then
		exit "$interrupted"
	fi
	if [ "$line_open" = 1 ]; then
		printf 'failed\n' 2>/dev/null || stdout_gone
		line_open=0
	fi
	printf 'error: %s\n' "$1" >&2
	shift
	for hint in "$@"; do
		printf '%s\n' "$hint" >&2
	done
	exit 1
}

on_signal() {
	interrupted=$1
	exit "$1"
}

usage_error() {
	printf 'error: %s\n' "$1" >&2
	printf 'Run the uninstaller with --help to see the options.\n' >&2
	exit 2
}

matches() {
	case "$1" in *"$nl"*) return 1 ;; esac
	printf '%s\n' "$1" | LC_ALL=C grep -Eq "$2"
}

pretty() {
	case "$1" in
	"${HOME:-/}"/*) printf '%s/%s' '~' "${1#"$HOME"/}" ;;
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

find_sha_tool() {
	if [ "$os" = Darwin ] && command -v shasum >/dev/null 2>&1; then
		sha_tool=shasum
	elif command -v sha256sum >/dev/null 2>&1; then
		sha_tool=sha256sum
	elif command -v shasum >/dev/null 2>&1; then
		sha_tool=shasum
	else
		return 1
	fi
}

sha256_of() {
	if [ "$sha_tool" = shasum ]; then
		shasum -a 256 "$1"
	else
		sha256sum "$1"
	fi 2>/dev/null | awk '{ print $1 }'
}

machine_name() {
	printf '%s %s' "$(uname -n 2>/dev/null)" "$(readlink /proc/self/ns/pid 2>/dev/null)"
}

boot_id() {
	if [ -r /proc/sys/kernel/random/boot_id ]; then
		cat /proc/sys/kernel/random/boot_id
	else
		sysctl -n kern.boottime 2>/dev/null | sed -n 's/^{ sec = \([0-9]*\),.*/\1/p'
	fi
}

process_start() {
	if [ -r /proc/self/stat ]; then
		if process_stat=$(cat "/proc/$1/stat" 2>/dev/null); then
			printf '%s\n' "${process_stat##*")"}" | awk '{ print $20 }'
		elif [ -e "/proc/$1" ] || kill -0 "$1" 2>/dev/null || ! (LC_ALL=C kill -0 "$1" 2>&1 | grep -qi 'no such process'); then
			return 2
		fi
	elif command -v ps >/dev/null 2>&1; then
		ps -o lstart= -p "$1" 2>/dev/null | sed -e 's/^ *//' -e 's/ *$//' -e 's/  */_/g'
	else
		return 2
	fi
}

owner_record() {
	printf 'pid=%s\nhost=%s\nboot=%s\nstart=%s\n' "$$" "$(machine_name)" "$(boot_id)" "$(process_start $$)"
}

record_value() {
	printf '%s\n' "$owner" | sed -n "s/^$1=//p" | head -n 1
}

owner_state() {
	if ! owner=$(cat "$1/owner" 2>/dev/null); then
		owner_pid=$(cat "$1/pid" 2>/dev/null) || return 2
		case "$owner_pid" in "" | *[!0-9]*) return 2 ;; esac
		kill -0 "$owner_pid" 2>/dev/null && return 0
		return 2
	fi
	owner_pid=$(record_value pid)
	case "$owner_pid" in "" | *[!0-9]*) return 2 ;; esac
	[ "$(record_value host)" = "$(machine_name)" ] || return 2
	[ "$(record_value boot)" = "$(boot_id)" ] || return 2
	started=$(process_start "$owner_pid") || return 2
	[ -n "$started" ] || return 1
	recorded=$(record_value start)
	if [ -n "$recorded" ] && [ "$started" != "$recorded" ]; then
		return 1
	fi
	return 0
}

create_lock() {
	mkdir "$1" 2>/dev/null || return 1
	if ! (set -C && : >"$1/owner") 2>/dev/null; then
		[ -e "$1/owner" ] || rmdir "$1" 2>/dev/null
		return 1
	fi
	if owner_record >"$1/owner.$$" 2>/dev/null && mv -f "$1/owner.$$" "$1/owner" 2>/dev/null; then
		return 0
	fi
	rm -f "$1/owner.$$" "$1/owner"
	rmdir "$1" 2>/dev/null
	return 1
}

break_lock() {
	(set -C && : >"$1/breaking") 2>/dev/null || return 1
	if [ "$(cat "$1/owner" 2>/dev/null)" = "$owner" ] && owner_record >"$1/owner.$$" 2>/dev/null && mv -f "$1/owner.$$" "$1/owner" 2>/dev/null; then
		rm -f "$1/breaking"
		return 0
	fi
	rm -f "$1/owner.$$" "$1/breaking"
	return 1
}

take_lock() {
	lock_tries=0
	while ! create_lock "$1"; do
		lock_problem=unknown
		if [ -L "$1" ] || { [ -e "$1" ] && [ ! -d "$1" ]; }; then
			return 1
		elif [ ! -e "$1" ]; then
			lock_problem=unwritable
		else
			owner_state "$1"
			case $? in
			0)
				lock_problem=busy
				return 1
				;;
			1)
				if break_lock "$1"; then
					detail "took over $1, left by process $owner_pid, which no longer runs"
					return 0
				fi
				;;
			esac
		fi
		lock_tries=$((lock_tries + 1))
		[ "$lock_tries" -lt 5 ] || return 1
		sleep 1
	done
}

drop_lock() {
	grep -qx "pid=$$" "$1/owner" 2>/dev/null || return 0
	rm -f "$1/owner"
	rmdir "$1" 2>/dev/null && return 0
	owner_record >"$1/owner" 2>/dev/null
	return 1
}

lock_install_dir() {
	if take_lock "$phys/$LOCK_NAME"; then
		dir_lock="$phys/$LOCK_NAME"
		return
	fi
	case "$lock_problem" in
	busy) die "another installer or uninstaller is working on $(pretty "$install_dir")." "Wait for it to finish, then try again." ;;
	unwritable) die "$(pretty "$install_dir") is not writable." "Choose a directory you can write to with --install-dir; the $program does not use sudo." ;;
	*)
		die "$phys/$LOCK_NAME was left by an installer or uninstaller that cannot be identified." \
			"If none is running, remove it with: rm -r $(quote_sh "$phys/$LOCK_NAME")" "Then try again."
		;;
	esac
}

lock_path_files() {
	attempts=0
	while ! take_lock "$HOME/.agent-bridge-path.lock"; do
		if [ "$lock_problem" != busy ] || [ "$attempts" -ge 30 ]; then
			return 1
		fi
		attempts=$((attempts + 1))
		sleep 1
	done
	path_lock="$HOME/.agent-bridge-path.lock"
}

unlock_path_files() {
	if [ -n "$path_lock" ]; then
		drop_lock "$path_lock"
		path_lock=""
	fi
}

path_lock_note() {
	case "$lock_problem" in
	busy) say "Another installer or uninstaller kept the shell startup files busy; they were not changed." ;;
	unwritable) say "$(pretty "$HOME") is not writable, so the shell startup files were not changed." ;;
	*)
		say "$HOME/.agent-bridge-path.lock was left by an installer or uninstaller that cannot be identified, so the shell startup files were not changed."
		say "If none is running, remove it with: rm -r $(quote_sh "$HOME/.agent-bridge-path.lock")"
		;;
	esac
}

create_file() {
	(set -C && : >"$1") 2>/dev/null
}

journal_value() {
	sed -n "s/^$1=//p" "$journal" | head -n 1
}

read_journal() {
	[ -f "$journal" ] && [ ! -L "$journal" ] || return 1
	[ "$(journal_value agent-bridge-install-journal)" = 1 ] || return 1
	j_phase=$(journal_value phase)
	j_previous=$(journal_value previous)
	j_previous_sha=$(journal_value previous_sha256)
	j_target_sha=$(journal_value target_sha256)
	j_staged=$(journal_value staged)
	j_backup=$(journal_value backup)
	case "$j_phase" in prepared | committed) ;; *) return 1 ;; esac
	matches "$j_target_sha" '^[0-9a-f]{64}$' || return 1
	matches "$j_staged" '^\.agent-bridge\.new\.[0-9]+$' || return 1
	if [ "$j_previous" = none ]; then
		[ -z "$j_previous_sha$j_backup" ]
	else
		matches "$j_previous_sha" '^[0-9a-f]{64}$' && matches "$j_backup" '^\.agent-bridge\.old\.[0-9]+$'
	fi
}

recover_legacy() {
	legacy="$phys/.agent-bridge.old"
	if [ ! -e "$binary" ] && [ ! -L "$binary" ] && [ -f "$legacy" ] && [ ! -L "$legacy" ]; then
		reported=$("$legacy" --version 2>/dev/null) || return 0
		case "$reported" in
		"agent-bridge "*)
			if mv "$legacy" "$binary"; then
				recovered=${reported#agent-bridge }
			fi
			;;
		esac
	fi
}

close_journal() {
	close_kept=""
	for close_file in "$@"; do
		[ -n "$close_file" ] || continue
		if ! rm -f "$close_file" 2>/dev/null || [ -e "$close_file" ] || [ -L "$close_file" ]; then
			say "Note: $close_file could not be removed and was kept."
			close_kept=1
		fi
	done
	[ -n "$close_kept" ] || rm -f "$journal"
}

recover() {
	recovery_problem=""
	recovered=""
	rm -f "$journal.tmp"
	if [ ! -e "$journal" ] && [ ! -L "$journal" ]; then
		recover_legacy
		return 0
	fi
	if ! read_journal; then
		recovery_problem="$journal is damaged."
		return 1
	fi
	current=""
	if [ -L "$binary" ] || { [ -e "$binary" ] && [ ! -f "$binary" ]; }; then
		current=unknown
	elif [ -f "$binary" ]; then
		current=$(sha256_of "$binary")
	fi
	if [ "$j_phase" = committed ]; then
		if [ "$current" != "$j_target_sha" ]; then
			recovery_problem="$binary is not the version that was being installed."
			return 1
		fi
	elif [ "$j_previous" = none ]; then
		if [ "$current" = "$j_target_sha" ]; then
			rm -f "$binary" || {
				recovery_problem="could not remove the unfinished $binary."
				return 1
			}
		elif [ -n "$current" ]; then
			recovery_problem="$binary is not the version that was being installed."
			return 1
		fi
	elif [ "$current" != "$j_previous_sha" ]; then
		if [ "$(sha256_of "$phys/$j_backup")" != "$j_previous_sha" ] ||
			{ [ -n "$current" ] && [ "$current" != "$j_target_sha" ]; }; then
			recovery_problem="neither $binary nor $phys/$j_backup is the version installed before ($j_previous)."
			return 1
		fi
		mv -f "$phys/$j_backup" "$binary" 2>/dev/null || {
			recovery_problem="could not move $phys/$j_backup back to $binary."
			return 1
		}
		recovered=$j_previous
	fi
	close_journal "$phys/$j_staged" "${j_backup:+$phys/$j_backup}"
}

recover_or_die() {
	recover || die "an earlier operation in $(pretty "$install_dir") was interrupted and cannot be finished automatically: $recovery_problem" \
		"Nothing was changed. See $TRANSACTIONS_DOC#manual-recovery"
	if [ -n "$recovered" ]; then
		say "Restored Agent Bridge $recovered, left by an interrupted installation."
	fi
}

running_pid() {
	case "$os" in
	Linux)
		for link in /proc/[0-9]*/exe; do
			if [ "$link" -ef "$binary" ]; then
				link=${link%/exe}
				printf '%s\n' "${link#/proc/}"
				return
			fi
		done
		;;
	Darwin)
		lsof_tool=$(command -v lsof 2>/dev/null || printf '/usr/sbin/lsof')
		if [ -x "$lsof_tool" ]; then
			"$lsof_tool" -t "$binary" 2>/dev/null | head -n 1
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
	[ -f "$binary" ] || return 0
	state=$("$binary" status --json 2>/dev/null || true)
	case "$state" in
	*'"running":true'*)
		die "Agent Bridge is currently running." "" \
			"Stop your active sessions and run:" "" "  $(stop_command)" "" "Then run the $program again."
		;;
	*'"running":false'*) ;;
	*)
		die "could not tell whether Agent Bridge is running: '$binary status' failed." \
			"If it is running, stop it with '$(stop_command)', then run the $program again."
		;;
	esac
	pid=$(running_pid)
	if [ -n "$pid" ]; then
		die "Agent Bridge is currently running from $binary (process $pid)." "" \
			"Stop your active sessions and run '$(stop_command)' with the AGENT_BRIDGE_HOME it was" \
			"started with, then run the $program again."
	fi
}

cleanup() {
	unlock_path_files
	if [ -n "$dir_lock" ]; then drop_lock "$dir_lock"; fi
}

quote_sh() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

quote_fish() {
	printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"
}

real_file() {
	real=$1
	hops=0
	while [ -L "$real" ] && [ "$hops" -lt 16 ]; do
		link=$(readlink "$real" 2>/dev/null) || return 1
		case "$link" in
		/*) real=$link ;;
		*) real="${real%/*}/$link" ;;
		esac
		hops=$((hops + 1))
	done
	[ -f "$real" ] && [ ! -L "$real" ]
}

rewrite_without() {
	kept="${1%/*}/.agent-bridge-path.$$"
	if create_file "$kept" && cp -p "$1" "$kept" 2>/dev/null; then
		grep -Fxv "$2" "$1" >"$kept"
		if [ $? -le 1 ] && mv -f "$kept" "$1" 2>/dev/null; then
			return 0
		fi
	fi
	rm -f "$kept"
	return 1
}

remove_line() {
	if [ ! -f "$1" ] || ! grep -Fxq "$2" "$1"; then
		return 0
	fi
	if real_file "$1" && rewrite_without "$real" "$2"; then
		removed="$removed$nl  Removed the PATH setting from $(pretty "$1")"
	else
		say "Could not update $(pretty "$1"); remove this line from it yourself:"
		say "  $2"
	fi
}

remove_path_lines() {
	case "${HOME:-}" in
	/*) ;;
	*) return ;;
	esac
	if ! lock_path_files; then
		path_lock_note
		say "Remove the lines ending with '$PATH_MARKER' from them yourself."
		return
	fi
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
	unlock_path_files
}

report_leftovers() {
	for leftover in "$phys"/.agent-bridge.new "$phys"/.agent-bridge.old "$phys"/.agent-bridge.new.* "$phys"/.agent-bridge.old.*; do
		if [ -f "$leftover" ]; then
			say "Note: $leftover was left by an earlier installation and was kept; delete it if you do not need it."
		fi
	done
}

main() {
	parse_args "$@"
	say "Agent Bridge uninstaller"
	say ""
	os=$(uname -s 2>/dev/null || true)
	find_sha_tool || die "the uninstaller needs sha256sum or shasum."
	trap cleanup EXIT
	trap 'on_signal 130' INT
	trap 'on_signal 143' TERM
	trap 'on_signal 129' HUP
	uninstalled=0

	binary="$install_dir/agent-bridge"
	if [ -d "$install_dir" ]; then
		phys=$(cd "$install_dir" 2>/dev/null && pwd -P) || die "could not open $install_dir."
		binary="$phys/agent-bridge"
		journal="$phys/$JOURNAL_NAME"
		lock_install_dir
		recover_or_die
	fi

	if [ -L "$binary" ]; then
		die "$binary is a symbolic link; not removing it."
	fi
	if [ -e "$binary" ]; then
		[ -f "$binary" ] || die "$binary is not a file; not removing it."
		reported=$("$binary" --version 2>/dev/null) || reported=""
		case "$reported" in
		"agent-bridge "*) version=${reported#agent-bridge } ;;
		*) die "$binary does not report an Agent Bridge version; not removing it." ;;
		esac
		ensure_not_running
		begin "Removing $(pretty "$binary")"
		rm -f "$binary" || die "could not remove $binary."
		finish
		uninstalled=1
	else
		say "Agent Bridge is not installed in $(pretty "$install_dir")."
		other=$(command -v agent-bridge 2>/dev/null || true)
		case "$other" in
		/*) say "An agent-bridge is still at $other; to remove it, run the uninstaller with --install-dir '${other%/*}'." ;;
		esac
	fi
	if [ -n "$phys" ]; then
		report_leftovers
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
