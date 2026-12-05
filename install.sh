#!/bin/sh
# Agent Bridge installer for Linux and macOS.
# https://github.com/OmegaMc1331/agent-bridge (MIT License)
#
#   curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- --help

set -u

REPO="OmegaMc1331/agent-bridge"
USER_AGENT="agent-bridge-installer"
PATH_MARKER="# Added by the Agent Bridge installer"
SEMVER='^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$'
MIN_GLIBC_MINOR=35
LOCK_NAME=.agent-bridge-install.lock
JOURNAL_NAME=.agent-bridge-install.journal
TRANSACTIONS_DOC="https://github.com/OmegaMc1331/agent-bridge/blob/main/docs/installer-transactions.md"
nl='
'

program=installer
github="https://github.com"
api="https://api.github.com"
protocol="=https"

requested=""
explicit=0
install_dir=""
modify_path=1
interactive=1
allow_downgrade=0
verbose=0

os=""
platform=""
target=""
tag=""
version=""
asset=""
folder=""
binary=""
phys=""
journal=""
installed=""
candidate=""
sha_tool=""
workdir=""
dir_lock=""
path_lock=""
lock_problem=""
owner=""
transaction=0
recovery_problem=""
recovered=""
previous_sha=""
target_sha=""
staged=""
backup=""
line_open=0
interrupted=""
http_status=""
fetch_status=0
path_state=""
path_files=""
path_failed=""

usage() {
	cat <<'EOF'
Install or update Agent Bridge on Linux and macOS.

Usage:
  curl -fsSL https://raw.githubusercontent.com/OmegaMc1331/agent-bridge/main/install.sh | sh -s -- [options]
  sh install.sh [options]

Options:
  --version <version>   Install this release, for example v0.2.2 (default: the latest stable release)
  --install-dir <dir>   Install into this absolute directory (default: ~/.local/bin)
  --no-modify-path      Do not add the directory to PATH in shell startup files
  --allow-downgrade     Allow replacing a newer installed version with an older one
  --non-interactive     Never ask a question
  --verbose             Print diagnostic details
  -h, --help            Show this help

The same settings can come from the environment: AGENT_BRIDGE_INSTALL_VERSION,
AGENT_BRIDGE_INSTALL_DIR, AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH=1,
AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE=1, AGENT_BRIDGE_INSTALL_NON_INTERACTIVE=1
and AGENT_BRIDGE_INSTALL_VERBOSE=1.
EOF
}

# Called when a write to standard output fails because nothing reads it any
# more (curl ... | sh | head). bash 3.2, the /bin/sh of macOS, keeps what it
# could not write and adds it to the next output of the shell, even when that
# goes to a file such as a lock record or the journal. The output now goes to
# /dev/null, and that text is flushed there.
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
	printf '%s\n' "${1:-OK}" 2>/dev/null || stdout_gone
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

# Run by the INT, TERM and HUP traps. In zsh 5.8, exit in a trap that interrupts
# a function takes effect only when that function returns, so the rest of the
# function runs first; die then exits with the signal's status instead of
# reporting an error caused by the interruption.
on_signal() {
	interrupted=$1
	exit "$1"
}

usage_error() {
	printf 'error: %s\n' "$1" >&2
	printf 'Run the installer with --help to see the options.\n' >&2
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

env_flag() {
	case "$1" in
	"" | 0 | false) return 1 ;;
	1 | true) return 0 ;;
	*) usage_error "$2 must be 1 or 0, not '$1'" ;;
	esac
}

parse_args() {
	requested="${AGENT_BRIDGE_INSTALL_VERSION:-}"
	install_dir="${AGENT_BRIDGE_INSTALL_DIR:-}"
	if env_flag "${AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH:-}" AGENT_BRIDGE_INSTALL_NO_MODIFY_PATH; then modify_path=0; fi
	if env_flag "${AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE:-}" AGENT_BRIDGE_INSTALL_ALLOW_DOWNGRADE; then allow_downgrade=1; fi
	if env_flag "${AGENT_BRIDGE_INSTALL_NON_INTERACTIVE:-}" AGENT_BRIDGE_INSTALL_NON_INTERACTIVE; then interactive=0; fi
	if env_flag "${AGENT_BRIDGE_INSTALL_VERBOSE:-}" AGENT_BRIDGE_INSTALL_VERBOSE; then verbose=1; fi

	while [ $# -gt 0 ]; do
		case "$1" in
		--version | --install-dir)
			[ $# -ge 2 ] || usage_error "$1 needs a value"
			if [ "$1" = --version ]; then requested=$2; else install_dir=$2; fi
			shift 2
			;;
		--version=*)
			requested=${1#*=}
			shift
			;;
		--install-dir=*)
			install_dir=${1#*=}
			shift
			;;
		--no-modify-path)
			modify_path=0
			shift
			;;
		--allow-downgrade)
			allow_downgrade=1
			shift
			;;
		--non-interactive)
			interactive=0
			shift
			;;
		--verbose)
			verbose=1
			shift
			;;
		-h | --help)
			usage
			exit 0
			;;
		*) usage_error "unknown option '$1'" ;;
		esac
	done

	case "$requested" in
	"" | latest) explicit=0 ;;
	*)
		version=${requested#v}
		if [ "${#version}" -gt 64 ] || ! matches "$version" "$SEMVER"; then
			usage_error "'$requested' is not a version such as v0.2.2"
		fi
		tag="v$version"
		explicit=1
		;;
	esac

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

	if [ -n "${AGENT_BRIDGE_INSTALL_TEST_SERVER:-}" ]; then
		if ! matches "$AGENT_BRIDGE_INSTALL_TEST_SERVER" '^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$'; then
			usage_error "AGENT_BRIDGE_INSTALL_TEST_SERVER must be http://127.0.0.1:<port>"
		fi
		github=$AGENT_BRIDGE_INSTALL_TEST_SERVER
		api="$AGENT_BRIDGE_INSTALL_TEST_SERVER/api"
		protocol="=http"
	fi
}

detect_platform() {
	os=$(uname -s 2>/dev/null || true)
	machine=$(uname -m 2>/dev/null || true)
	case "$os" in
	Linux) detect_linux ;;
	Darwin) detect_macos ;;
	*)
		die "Agent Bridge has no release for ${os:-this system} ${machine:-}." \
			"On Windows, run this in PowerShell instead:" \
			"  irm https://raw.githubusercontent.com/$REPO/main/install.ps1 | iex"
		;;
	esac
}

detect_linux() {
	case "$machine" in
	x86_64 | amd64)
		arch=x86_64
		platform="Linux x64"
		;;
	aarch64 | arm64)
		arch=aarch64
		platform="Linux ARM64"
		;;
	*)
		die "Agent Bridge has no release for Linux on $machine." \
			"Releases exist for Linux x64 and ARM64, macOS (Apple silicon and Intel) and Windows x64."
		;;
	esac
	if [ "$(getconf LONG_BIT 2>/dev/null || true)" = 32 ]; then
		die "this system runs a 32-bit userland on a $machine processor; Agent Bridge needs a 64-bit system."
	fi
	glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null || true)
	case "$glibc" in
	"glibc "*)
		glibc=${glibc#glibc }
		major=${glibc%%.*}
		minor=${glibc#*.}
		minor=${minor%%.*}
		case "$major$minor" in
		*[!0-9]* | "") ;;
		*)
			if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt "$MIN_GLIBC_MINOR" ]; }; then
				die "Agent Bridge needs glibc 2.$MIN_GLIBC_MINOR or newer; this system has glibc $glibc." \
					"See https://github.com/$REPO/blob/main/docs/installation.md#requirements"
			fi
			;;
		esac
		;;
	*)
		if ldd --version 2>&1 | grep -qi musl; then
			die "this system uses the musl C library; Agent Bridge release binaries need glibc 2.$MIN_GLIBC_MINOR or newer."
		fi
		;;
	esac
	target="$arch-unknown-linux-gnu"
}

detect_macos() {
	case "$machine" in
	arm64 | aarch64)
		arch=aarch64
		platform="macOS Apple silicon"
		;;
	x86_64)
		if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ] ||
			[ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
			arch=aarch64
			platform="macOS Apple silicon (shell running under Rosetta)"
		else
			arch=x86_64
			platform="macOS Intel"
		fi
		;;
	*) die "Agent Bridge has no release for macOS on $machine." ;;
	esac
	product=$(sw_vers -productVersion 2>/dev/null || true)
	major=${product%%.*}
	case "$major" in
	"" | *[!0-9]*) ;;
	*)
		if [ "$major" -lt 11 ]; then
			die "Agent Bridge needs macOS 11 or later; this Mac runs macOS $product."
		fi
		;;
	esac
	target="$arch-apple-darwin"
}

require_tools() {
	for tool in curl tar gzip mktemp grep sed awk tr head tail cat cp mv rm mkdir rmdir chmod; do
		command -v "$tool" >/dev/null 2>&1 || die "the installer needs '$tool', which is not on PATH."
	done
	find_sha_tool || die "the installer needs sha256sum or shasum to verify the download."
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

open_install_dir() {
	if [ ! -d "$install_dir" ]; then
		mkdir -p "$install_dir" 2>/dev/null ||
			die "could not create $install_dir." "Choose a directory you can write to with --install-dir; the installer does not use sudo."
	fi
	phys=$(cd "$install_dir" 2>/dev/null && pwd -P) || die "could not open $install_dir."
	if [ "$phys" != "$install_dir" ]; then
		say "Install directory: $(pretty "$install_dir"), which is $phys"
	fi
	if [ ! -w "$phys" ]; then
		die "$install_dir is not writable." "Choose a directory you can write to with --install-dir; the installer does not use sudo."
	fi
	binary="$phys/agent-bridge"
	journal="$phys/$JOURNAL_NAME"
}

cleanup() {
	if [ "$transaction" = 1 ]; then
		transaction=0
		if ! recover; then
			printf 'error: the interrupted installation could not be undone: %s\n' "$recovery_problem" >&2
			printf 'Run the installer again to finish it. See %s#manual-recovery\n' "$TRANSACTIONS_DOC" >&2
		fi
	fi
	if [ -n "$workdir" ] && [ -d "$workdir" ]; then rm -rf "$workdir"; fi
	unlock_path_files
	if [ -n "$dir_lock" ]; then drop_lock "$dir_lock"; fi
}

curl_get() {
	curl --proto "$protocol" --proto-redir "$protocol" --tlsv1.2 --silent --show-error \
		--connect-timeout 20 --retry 2 --retry-delay 1 --user-agent "$USER_AGENT" "$@"
}

fetch() {
	fetch_status=0
	http_status=$(curl_get --location --output "$2" --write-out '%{http_code}' "$1" 2>"$workdir/curl.log") || fetch_status=$?
	detail "GET $1: HTTP $http_status, curl exit $fetch_status"
}

last_curl_error() {
	sed -n '$p' "$workdir/curl.log" 2>/dev/null
}

api_get() {
	fetch_status=0
	http_status=$(curl_get --location --header 'Accept: application/vnd.github+json' \
		--header 'X-GitHub-Api-Version: 2022-11-28' --dump-header "$workdir/api.headers" \
		--output "$workdir/api.json" --write-out '%{http_code}' "$1" 2>"$workdir/curl.log") || fetch_status=$?
	detail "GET $1: HTTP $http_status, curl exit $fetch_status"
	if [ "$fetch_status" != 0 ]; then
		die "could not reach GitHub: $(last_curl_error)"
	fi
}

rate_limited() {
	case "$http_status" in
	429) return 0 ;;
	403) ;;
	*) return 1 ;;
	esac
	tr -d '\r' <"$workdir/api.headers" | grep -iq '^x-ratelimit-remaining: *0$' ||
		grep -iq 'rate limit' "$workdir/api.json"
}

json_field() {
	[ "$(grep -o "\"$1\"[[:space:]]*:" "$workdir/release.json" | awk 'END { print NR }')" = 1 ] || return 0
	grep -o "\"$1\"[[:space:]]*:[[:space:]]*[^,}]*" "$workdir/release.json" |
		sed -e 's/^[^:]*:[[:space:]]*//' -e 's/[[:space:]]*$//'
}

read_release() {
	tr -d '\r\n' <"$workdir/api.json" >"$workdir/release.json"
	grep -q '^[[:space:]]*{.*}[[:space:]]*$' "$workdir/release.json" || die "GitHub sent an unexpected answer for the release."
	found=$(json_field tag_name)
	draft=$(json_field draft)
	prerelease=$(json_field prerelease)
	case "$found" in
	'"v'*'"')
		found=${found#\"}
		found=${found%\"}
		;;
	*) die "GitHub sent an unexpected answer for the release." ;;
	esac
	case "$draft$prerelease" in
	falsefalse | falsetrue) ;;
	truefalse | truetrue) die "GitHub returned a draft release." ;;
	*) die "GitHub sent an unexpected answer for the release." ;;
	esac
	if [ "$explicit" = 1 ]; then
		[ "$found" = "$tag" ] || die "GitHub returned release '$found' when asked for $tag."
		if [ "$prerelease" = true ]; then
			say "Note: $tag is a pre-release."
		fi
	else
		[ "$prerelease" = false ] || die "the latest release on GitHub is marked as a pre-release."
		tag=$found
	fi
}

latest_tag_from_web() {
	location=$(curl_get --output /dev/null --write-out '%{redirect_url}' "$github/$REPO/releases/latest" 2>"$workdir/curl.log") ||
		die "could not reach GitHub: $(last_curl_error)"
	case "$location" in
	"$github/$REPO/releases/tag/"*) tag=${location##*/} ;;
	*) die "could not find the latest release of Agent Bridge on GitHub." ;;
	esac
}

resolve_release() {
	if [ "$explicit" = 1 ]; then
		api_get "$api/repos/$REPO/releases/tags/$tag"
	else
		api_get "$api/repos/$REPO/releases/latest"
	fi
	case "$http_status" in
	200) read_release ;;
	404)
		if [ "$explicit" = 1 ]; then
			die "release $tag was not found." "See https://github.com/$REPO/releases for the available versions."
		fi
		die "no stable release of Agent Bridge was found."
		;;
	*)
		if ! rate_limited; then
			die "GitHub answered HTTP $http_status when asked for the release."
		fi
		say "The GitHub API rate limit is reached; reading the release from github.com instead."
		if [ "$explicit" = 0 ]; then
			latest_tag_from_web
		fi
		;;
	esac
	version=${tag#v}
	if [ "${#version}" -gt 64 ] || ! matches "$version" "$SEMVER"; then
		die "GitHub returned an unexpected release tag."
	fi
	folder="agent-bridge-$tag-$target"
	asset="$folder.tar.gz"
}

read_installed() {
	installed=""
	if [ -L "$binary" ]; then
		die "$binary is a symbolic link." "Remove it, or choose another directory with --install-dir."
	fi
	[ -e "$binary" ] || return 0
	[ -f "$binary" ] || die "$binary exists and is not a file."
	reported=$("$binary" --version 2>/dev/null) || reported=""
	case "$reported" in
	"agent-bridge "*) installed=${reported#agent-bridge } ;;
	esac
	if ! matches "$installed" "$SEMVER"; then
		die "$binary exists but does not report an Agent Bridge version." \
			"Remove it, or choose another directory with --install-dir."
	fi
}

compare_identifiers() {
	if [ "$1" = "$2" ]; then
		order=same
		return
	fi
	case "$1" in *[!0-9]*) left_numeric=0 ;; *) left_numeric=1 ;; esac
	case "$2" in *[!0-9]*) right_numeric=0 ;; *) right_numeric=1 ;; esac
	if [ "$left_numeric" = 1 ] && [ "$right_numeric" = 1 ]; then
		if [ "${#1}" -ne "${#2}" ]; then
			if [ "${#1}" -lt "${#2}" ]; then order=older; else order=newer; fi
			return
		fi
	elif [ "$left_numeric" = 1 ]; then
		order=older
		return
	elif [ "$right_numeric" = 1 ]; then
		order=newer
		return
	fi
	first=$(printf '%s\n%s\n' "$1" "$2" | LC_ALL=C sort | head -n 1)
	if [ "$first" = "$1" ]; then order=older; else order=newer; fi
}

compare_versions() {
	left_core=${1%%-*}
	right_core=${2%%-*}
	left_pre=""
	right_pre=""
	case "$1" in *-*) left_pre=${1#*-} ;; esac
	case "$2" in *-*) right_pre=${2#*-} ;; esac
	for _ in 1 2 3; do
		left_part=${left_core%%.*}
		right_part=${right_core%%.*}
		left_core=${left_core#*.}
		right_core=${right_core#*.}
		if [ "$left_part" -lt "$right_part" ]; then
			order=older
			return
		fi
		if [ "$left_part" -gt "$right_part" ]; then
			order=newer
			return
		fi
	done
	if [ -z "$left_pre" ] && [ -z "$right_pre" ]; then
		order=same
	elif [ -z "$left_pre" ]; then
		order=newer
	elif [ -z "$right_pre" ]; then
		order=older
	else
		while :; do
			if [ -z "$left_pre" ] && [ -z "$right_pre" ]; then
				order=same
				return
			fi
			if [ -z "$left_pre" ]; then
				order=older
				return
			fi
			if [ -z "$right_pre" ]; then
				order=newer
				return
			fi
			left_part=${left_pre%%.*}
			right_part=${right_pre%%.*}
			case "$left_pre" in *.*) left_pre=${left_pre#*.} ;; *) left_pre="" ;; esac
			case "$right_pre" in *.*) right_pre=${right_pre#*.} ;; *) right_pre="" ;; esac
			compare_identifiers "$left_part" "$right_part"
			[ "$order" = same ] || return
		done
	fi
}

confirm_downgrade() {
	say "Agent Bridge $installed is installed in $(pretty "$install_dir"); $version is older."
	say "An older version may not open data that a newer one has upgraded: database upgrades only go forward."
	if [ "$allow_downgrade" = 1 ]; then
		return
	fi
	if [ "$interactive" = 1 ] && (: </dev/tty) 2>/dev/null; then
		printf 'Install %s anyway? [y/N] ' "$version"
		answer=""
		read -r answer </dev/tty || answer=""
		case "$answer" in
		y | Y | yes | Yes | YES) return ;;
		esac
		say "Nothing was changed."
		exit 1
	fi
	die "refusing to replace $installed with the older $version without confirmation." \
		"Run the installer again with --allow-downgrade to do it anyway."
}

download() {
	fetch "$github/$REPO/releases/download/$tag/$1" "$workdir/$1"
	if [ "$fetch_status" != 0 ]; then
		case "$fetch_status" in
		18) die "the download of $1 was interrupted." ;;
		28) die "the download of $1 timed out." ;;
		*) die "could not download $1: $(last_curl_error)" ;;
		esac
	fi
	case "$http_status" in
	200) ;;
	404) die "$2" ;;
	*) die "GitHub answered HTTP $http_status for $1." ;;
	esac
}

verify_checksum() {
	tr -d '\r' <"$workdir/SHA256SUMS" |
		awk -v name="$asset" 'NF == 2 && ($2 == name || $2 == ("*" name)) { print $1 }' >"$workdir/expected"
	count=$(awk 'END { print NR }' "$workdir/expected")
	[ "$count" -gt 0 ] || die "SHA256SUMS has no entry for $asset; refusing to install."
	[ "$count" -eq 1 ] || die "SHA256SUMS lists $asset more than once; refusing to install."
	expected=$(tr 'A-F' 'a-f' <"$workdir/expected")
	matches "$expected" '^[0-9a-f]{64}$' || die "the checksum for $asset in SHA256SUMS is malformed; refusing to install."
	actual=$(sha256_of "$workdir/$asset")
	detail "expected $expected"
	detail "actual   $actual"
	if [ "$actual" != "$expected" ]; then
		die "the SHA-256 checksum of $asset does not match SHA256SUMS; refusing to install." \
			"The download may be damaged or altered. Nothing was changed."
	fi
}

reports_version() {
	reported=$("$1" --version 2>/dev/null) && [ "$reported" = "agent-bridge $version" ]
}

extract_binary() {
	tar -tzf "$workdir/$asset" >"$workdir/entries" 2>/dev/null || die "$asset is damaged and cannot be read."
	tar -tvzf "$workdir/$asset" >"$workdir/listing" 2>/dev/null || die "$asset is damaged and cannot be read."
	if ! awk -v top="$folder" '
		$0 != top && $0 != top "/" && index($0, top "/") != 1 { bad = 1 }
		$0 ~ /(^|\/)\.\.(\/|$)/ { bad = 1 }
		END { exit bad }
	' "$workdir/entries"; then
		die "$asset contains paths outside its folder; refusing to extract it."
	fi
	if ! awk '{ kind = substr($0, 1, 1); if (kind != "-" && kind != "d") bad = 1 } END { exit bad }' "$workdir/listing"; then
		die "$asset contains links or special files; refusing to extract it."
	fi
	[ "$(grep -Fxc "$folder/agent-bridge" "$workdir/entries")" = 1 ] ||
		die "$asset does not contain $folder/agent-bridge."
	mkdir "$workdir/extract" || die "could not create a temporary directory."
	tar -xzf "$workdir/$asset" -C "$workdir/extract" "$folder/agent-bridge" 2>/dev/null ||
		die "$asset is damaged and cannot be extracted."
	candidate="$workdir/extract/$folder/agent-bridge"
	if [ -L "$candidate" ] || [ ! -f "$candidate" ]; then
		die "$asset does not contain a regular agent-bridge file."
	fi
	chmod 755 "$candidate"
	if ! reports_version "$candidate"; then
		die "the downloaded agent-bridge does not run on this system (it reported '${reported:-nothing}')." \
			"Linux needs glibc 2.$MIN_GLIBC_MINOR or newer; macOS needs version 11 or later."
	fi
}

write_journal() {
	rm -f "$journal.tmp"
	{
		printf 'agent-bridge-install-journal=1\n'
		printf 'phase=%s\n' "$1"
		printf 'previous=%s\n' "${installed:-none}"
		printf 'previous_sha256=%s\n' "$previous_sha"
		printf 'target=%s\n' "$version"
		printf 'target_sha256=%s\n' "$target_sha"
		printf 'staged=%s\n' "${staged##*/}"
		printf 'backup=%s\n' "${backup##*/}"
	} >"$journal.tmp" 2>/dev/null && mv -f "$journal.tmp" "$journal" 2>/dev/null
}

rollback() {
	transaction=0
	if ! recover; then
		die "$1, and the previous state could not be put back: $recovery_problem" \
			"Run the installer again to finish restoring it. See $TRANSACTIONS_DOC#manual-recovery"
	fi
}

abort_transaction() {
	rollback "$1"
	die "$1; nothing was changed."
}

prepare_files() {
	staged="$phys/.agent-bridge.new.$$"
	backup=""
	previous_sha=""
	if [ -n "$installed" ]; then
		backup="$phys/.agent-bridge.old.$$"
		previous_sha=$(sha256_of "$binary")
	fi
	target_sha=$(sha256_of "$candidate")
	if ! write_journal prepared; then
		rm -f "$journal.tmp"
		die "could not write to $install_dir; nothing was changed."
	fi
	transaction=1
	if ! create_file "$staged"; then
		transaction=0
		rm -f "$journal"
		die "could not create $staged; nothing was changed."
	fi
	if [ -n "$backup" ] && ! create_file "$backup"; then
		transaction=0
		rm -f "$staged" "$journal"
		die "could not create $backup; nothing was changed."
	fi
}

install_binary() {
	prepare_files
	if ! cp "$candidate" "$staged" 2>/dev/null || ! chmod 755 "$staged" 2>/dev/null ||
		[ "$(sha256_of "$staged")" != "$target_sha" ]; then
		abort_transaction "could not write the new agent-bridge to $install_dir"
	fi
	if [ -n "$backup" ] && { ! cp -p "$binary" "$backup" 2>/dev/null || [ "$(sha256_of "$backup")" != "$previous_sha" ]; }; then
		abort_transaction "could not back up $binary"
	fi
	if ! reports_version "$staged"; then
		abort_transaction "the new agent-bridge does not run from $install_dir (it reported '${reported:-nothing}')"
	fi
	ensure_not_running
	if ! mv -f "$staged" "$binary" 2>/dev/null; then
		abort_transaction "could not replace $binary"
	fi
	if ! reports_version "$binary" || [ "$(sha256_of "$binary")" != "$target_sha" ]; then
		rollback "the installed agent-bridge did not start"
		if [ -n "$installed" ]; then
			die "the installed agent-bridge did not start; Agent Bridge $installed was restored."
		fi
		die "the installed agent-bridge did not start; it was removed."
	fi
	if ! write_journal committed; then
		abort_transaction "could not record the new agent-bridge in $install_dir"
	fi
	transaction=0
	close_journal "$backup"
}

started_meanwhile() {
	state=$("$binary" status --json 2>/dev/null || true)
	case "$state" in
	*'"running":true'*) ;;
	*) return 1 ;;
	esac
	case "$state" in
	*"\"version\":\"$version\""*) return 1 ;;
	esac
}

quote_sh() {
	printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

quote_fish() {
	printf "'%s'" "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g")"
}

append_line() {
	if [ -f "$1" ] && grep -Fxq "$2" "$1"; then
		path_files="$path_files$nl  Already set in $(pretty "$1")"
		return 0
	fi
	if [ -f "$1" ] && [ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ]; then
		printf '\n' >>"$1" 2>/dev/null
	fi
	if printf '%s\n' "$2" >>"$1" 2>/dev/null; then
		path_files="$path_files$nl  Added $(pretty "$install_dir") to PATH in $(pretty "$1")"
	else
		path_failed="$path_failed$nl  Could not write to $(pretty "$1"); add this line to it yourself:$nl  $2"
	fi
}

update_startup_files() {
	quoted=$(quote_sh "$install_dir")
	sh_line="case \":\${PATH}:\" in *:$quoted:*) ;; *) PATH=$quoted:\"\${PATH}\"; export PATH ;; esac $PATH_MARKER"
	case "${SHELL:-}" in
	*/bash | bash)
		append_line "$HOME/.bashrc" "$sh_line"
		if [ -f "$HOME/.bash_profile" ]; then
			append_line "$HOME/.bash_profile" "$sh_line"
		else
			append_line "$HOME/.profile" "$sh_line"
		fi
		;;
	*/zsh | zsh)
		append_line "${ZDOTDIR:-$HOME}/.zshrc" "$sh_line"
		;;
	*/fish | fish)
		fish_dir="${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d"
		mkdir -p "$fish_dir" 2>/dev/null
		quoted=$(quote_fish "$install_dir")
		append_line "$fish_dir/agent-bridge.fish" "if not contains -- $quoted \$PATH; set -gx PATH $quoted \$PATH; end $PATH_MARKER"
		;;
	*)
		append_line "$HOME/.profile" "$sh_line"
		;;
	esac
}

configure_path() {
	case "${HOME:-}" in
	/*) ;;
	*)
		path_state=manual
		return
		;;
	esac
	case ":${PATH:-}:" in
	*":$install_dir:"*)
		path_state=active
		return
		;;
	esac
	if [ "$modify_path" = 0 ]; then
		path_state=manual
		return
	fi
	path_state=configured
	begin "Updating PATH"
	if lock_path_files; then
		update_startup_files
		unlock_path_files
	else
		path_failed="$nl$(path_lock_note | sed 's/^/  /')"
	fi
	if [ -z "$path_files" ]; then
		finish "failed"
		path_state=manual
	else
		finish
	fi
	if [ -n "$path_files$path_failed" ]; then
		say "${path_files#"$nl"}$path_failed"
	fi
}

print_path_help() {
	case "${SHELL:-}" in
	*/fish | fish) say "  set -gx PATH $(quote_fish "$install_dir") \$PATH" ;;
	*) say "  export PATH=$(quote_sh "$install_dir"):\"\$PATH\"" ;;
	esac
}

print_next_steps() {
	other=$(command -v agent-bridge 2>/dev/null || true)
	case "$other" in
	/*)
		if [ "$path_state" != configured ] && ! [ "$other" -ef "$binary" ]; then
			say ""
			say "Note: $other comes before $binary on PATH, so 'agent-bridge' runs that one."
		fi
		;;
	esac
	say ""
	case "$path_state" in
	active)
		say "Run agent-bridge to get started."
		;;
	configured)
		say "Open a new terminal, or run this command to use agent-bridge in this one:"
		print_path_help
		say "Then run agent-bridge to get started."
		;;
	manual)
		say "$(pretty "$install_dir") is not on your PATH. Add it with:"
		print_path_help
		say "or run $binary directly."
		;;
	esac
}

main() {
	parse_args "$@"
	say "Agent Bridge installer"
	say ""
	detect_platform
	require_tools

	workdir=$(mktemp -d "${TMPDIR:-/tmp}/agent-bridge-install.XXXXXXXXXX") ||
		die "could not create a temporary directory."
	trap cleanup EXIT
	trap 'on_signal 130' INT
	trap 'on_signal 143' TERM
	trap 'on_signal 129' HUP

	resolve_release
	say "Platform: $platform ($target)"
	say "Version: $version"
	say ""

	open_install_dir
	lock_install_dir
	recover_or_die
	read_installed
	action=install
	if [ -n "$installed" ]; then
		compare_versions "$installed" "$version"
		case "$order" in
		same) action=none ;;
		older) action=update ;;
		newer)
			if [ "$explicit" = 0 ]; then
				say "Agent Bridge $installed is installed in $(pretty "$install_dir"), newer than the latest stable release ($version)."
				say "Nothing was changed."
				exit 0
			fi
			confirm_downgrade
			action=downgrade
			;;
		esac
	fi

	if [ "$action" = none ]; then
		say "Agent Bridge $version is already installed in $(pretty "$install_dir")."
		configure_path
		print_next_steps
		exit 0
	fi

	ensure_not_running

	begin "Downloading $asset"
	download SHA256SUMS "release $tag has no SHA256SUMS file; refusing to install without a checksum."
	download "$asset" "release $tag has no archive for $platform ($asset)."
	finish

	begin "Verifying SHA-256 checksum"
	verify_checksum
	finish

	begin "Installing to $(pretty "$install_dir")"
	extract_binary
	install_binary
	finish

	configure_path

	say ""
	case "$action" in
	update) say "Agent Bridge updated from $installed to $version." ;;
	downgrade) say "Agent Bridge $version installed in place of $installed." ;;
	*) say "Agent Bridge $version installed successfully." ;;
	esac
	if [ -n "$installed" ] && started_meanwhile; then
		say ""
		say "Note: Agent Bridge was started while it was being updated, and still runs $installed."
		say "Run '$(stop_command)' when your sessions allow it, then start it again to use $version."
	fi
	print_next_steps
}

main "$@"
