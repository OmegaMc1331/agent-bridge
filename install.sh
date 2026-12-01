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
SEMVER='^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'
MIN_GLIBC_MINOR=35
nl='
'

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
assets_known=0
binary=""
installed=""
candidate=""
sha_tool=""
workdir=""
lock=""
staged=""
backup=""
swapping=0
line_open=0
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
  --version <version>   Install this release, for example v0.2.1 (default: the latest stable release)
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

say() {
	printf '%s\n' "$*"
}

begin() {
	printf '%s... ' "$1"
	line_open=1
}

finish() {
	printf '%s\n' "${1:-OK}"
	line_open=0
}

detail() {
	if [ "$verbose" = 1 ]; then
		if [ "$line_open" = 1 ]; then
			printf '\n'
			line_open=0
		fi
		printf '  %s\n' "$*" >&2
	fi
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
	printf 'Run the installer with --help to see the options.\n' >&2
	exit 2
}

matches() {
	case "$1" in *"$nl"*) return 1 ;; esac
	printf '%s\n' "$1" | grep -Eq "$2"
}

pretty() {
	case "$1" in
	"$HOME"/*) printf '%s/%s' '~' "${1#"$HOME"/}" ;;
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
			usage_error "'$requested' is not a version such as v0.2.1"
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
	binary="$install_dir/agent-bridge"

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
	for tool in curl tar gzip mktemp grep sed awk tr head tail cp mv rm mkdir chmod; do
		command -v "$tool" >/dev/null 2>&1 || die "the installer needs '$tool', which is not on PATH."
	done
	if [ "$os" = Darwin ] && command -v shasum >/dev/null 2>&1; then
		sha_tool=shasum
	elif command -v sha256sum >/dev/null 2>&1; then
		sha_tool=sha256sum
	elif command -v shasum >/dev/null 2>&1; then
		sha_tool=shasum
	else
		die "the installer needs sha256sum or shasum to verify the download."
	fi
}

cleanup() {
	if [ "$swapping" = 1 ]; then
		restore_previous
	fi
	if [ -n "$staged" ]; then rm -f "$staged"; fi
	if [ -n "$workdir" ] && [ -d "$workdir" ]; then rm -rf "$workdir"; fi
	if [ -n "$lock" ]; then
		rm -f "$lock/pid"
		rmdir "$lock" 2>/dev/null
	fi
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

json_value() {
	grep -o "\"$1\"[[:space:]]*:[[:space:]]*[^,}]*" "$workdir/release.json" | head -n 1 |
		sed -e 's/^[^:]*:[[:space:]]*//' -e 's/^"\(.*\)"[[:space:]]*$/\1/' -e 's/[[:space:]]*$//'
}

read_release() {
	tr -d '\r\n' <"$workdir/api.json" >"$workdir/release.json"
	found=$(json_value tag_name)
	draft=$(json_value draft)
	prerelease=$(json_value prerelease)
	[ -n "$found" ] || die "GitHub sent an unexpected answer for the release."
	if [ "$draft" != false ]; then
		die "GitHub returned a draft release."
	fi
	if [ "$explicit" = 1 ]; then
		[ "$found" = "$tag" ] || die "GitHub returned release '$found' when asked for $tag."
		if [ "$prerelease" = true ]; then
			say "Note: $tag is a pre-release."
		fi
	else
		[ "$prerelease" = false ] || die "the latest release on GitHub is marked as a pre-release."
		tag=$found
	fi
	grep -o '"name"[[:space:]]*:[[:space:]]*"[^"]*"' "$workdir/release.json" |
		sed 's/^.*"\([^"]*\)"$/\1/' >"$workdir/assets"
	assets_known=1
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
	if [ "$assets_known" = 1 ]; then
		grep -Fxq "$asset" "$workdir/assets" || die "release $tag has no archive for $platform ($asset)."
		grep -Fxq SHA256SUMS "$workdir/assets" || die "release $tag has no SHA256SUMS file; refusing to install without a checksum."
	fi
}

read_installed() {
	installed=""
	if [ -L "$binary" ]; then
		die "$binary is a symbolic link." "Remove it, or choose another directory with --install-dir."
	fi
	[ -e "$binary" ] || return 0
	[ -f "$binary" ] || die "$binary exists and is not a file."
	reported=$("$binary" --version 2>/dev/null || true)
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
	[ -f "$binary" ] || return 0
	state=$("$binary" status --json 2>/dev/null || true)
	case "$state" in
	*'"running":true'*)
		die "Agent Bridge is currently running." "" \
			"Stop your active sessions and run:" "" "  $(stop_command)" "" "Then run the installer again."
		;;
	*'"running":false'*) ;;
	*)
		die "could not tell whether Agent Bridge is running: '$binary status' failed." \
			"If it is running, stop it with '$(stop_command)', then run the installer again."
		;;
	esac
	pid=$(running_pid)
	if [ -n "$pid" ]; then
		die "Agent Bridge is currently running from $binary (process $pid)." "" \
			"Stop your active sessions and run '$(stop_command)' with the AGENT_BRIDGE_HOME it was" \
			"started with, then run the installer again."
	fi
}

take_lock() {
	if [ ! -d "$install_dir" ]; then
		mkdir -p "$install_dir" 2>/dev/null ||
			die "could not create $install_dir." "Choose a directory you can write to with --install-dir; the installer does not use sudo."
	fi
	if [ ! -w "$install_dir" ]; then
		die "$install_dir is not writable." "Choose a directory you can write to with --install-dir; the installer does not use sudo."
	fi
	candidate_lock="$install_dir/.agent-bridge-install.lock"
	if ! mkdir "$candidate_lock" 2>/dev/null; then
		owner=$(cat "$candidate_lock/pid" 2>/dev/null || true)
		case "$owner" in
		"" | *[!0-9]*) owner="" ;;
		esac
		if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
			rm -f "$candidate_lock/pid"
			rmdir "$candidate_lock" 2>/dev/null
		fi
		mkdir "$candidate_lock" 2>/dev/null ||
			die "another installation into $install_dir is in progress." \
				"If none is running, remove $candidate_lock and try again."
	fi
	lock=$candidate_lock
	printf '%s\n' "$$" >"$lock/pid"
	rm -f "$install_dir/.agent-bridge.new" "$install_dir/.agent-bridge.old"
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
	404) die "$1 was not found in release $tag." ;;
	*) die "GitHub answered HTTP $http_status for $1." ;;
	esac
}

sha256_of() {
	if [ "$sha_tool" = shasum ]; then
		shasum -a 256 "$1"
	else
		sha256sum "$1"
	fi | awk '{ print $1 }'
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
	reported=$("$candidate" --version 2>/dev/null || true)
	if [ "$reported" != "agent-bridge $version" ]; then
		die "the downloaded agent-bridge does not run on this system (it reported '${reported:-nothing}')." \
			"Linux needs glibc 2.$MIN_GLIBC_MINOR or newer; macOS needs version 11 or later."
	fi
}

restore_previous() {
	swapping=0
	if [ -n "$backup" ] && [ -f "$backup" ]; then
		if mv -f "$backup" "$binary"; then
			backup=""
		else
			printf 'error: could not restore %s; the previous binary is kept in %s\n' "$binary" "$backup" >&2
		fi
	elif [ -z "$installed" ]; then
		rm -f "$binary"
	fi
}

replace_binary() {
	staged="$install_dir/.agent-bridge.new"
	if ! { cp "$candidate" "$staged" && chmod 755 "$staged"; } 2>/dev/null; then
		die "could not write to $install_dir."
	fi
	if [ -n "$installed" ]; then
		backup="$install_dir/.agent-bridge.old"
		cp -p "$binary" "$backup" 2>/dev/null || die "could not back up $binary; nothing was changed."
	fi
	swapping=1
	if ! mv -f "$staged" "$binary" 2>/dev/null; then
		restore_previous
		die "could not replace $binary; the previous version is unchanged."
	fi
	staged=""
	reported=$("$binary" --version 2>/dev/null || true)
	if [ "$reported" != "agent-bridge $version" ]; then
		restore_previous
		if [ -n "$installed" ]; then
			die "the installed agent-bridge did not start; Agent Bridge $installed was restored."
		fi
		die "the installed agent-bridge did not start; it was removed."
	fi
	swapping=0
	if [ -n "$backup" ]; then
		rm -f "$backup"
		backup=""
	fi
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
	if [ -s "$1" ] && [ -n "$(tail -c 1 "$1")" ]; then
		printf '\n' >>"$1" 2>/dev/null
	fi
	if printf '%s\n' "$2" >>"$1" 2>/dev/null; then
		path_files="$path_files$nl  Added $(pretty "$install_dir") to PATH in $(pretty "$1")"
	else
		path_failed="$path_failed$nl  Could not write to $(pretty "$1"); add this line to it yourself:$nl  $2"
	fi
}

configure_path() {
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
	quoted=$(quote_sh "$install_dir")
	sh_line="case \":\${PATH}:\" in *:$quoted:*) ;; *) PATH=$quoted:\"\${PATH}\"; export PATH ;; esac $PATH_MARKER"
	begin "Updating PATH"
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
	trap 'exit 130' INT
	trap 'exit 143' TERM
	trap 'exit 129' HUP

	resolve_release
	say "Platform: $platform ($target)"
	say "Version: $version"
	say ""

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
	take_lock

	begin "Downloading $asset"
	download "$asset"
	download SHA256SUMS
	finish

	begin "Verifying SHA-256 checksum"
	verify_checksum
	finish

	begin "Installing to $(pretty "$install_dir")"
	extract_binary
	ensure_not_running
	replace_binary
	finish

	configure_path

	say ""
	case "$action" in
	update) say "Agent Bridge updated from $installed to $version." ;;
	downgrade) say "Agent Bridge $version installed in place of $installed." ;;
	*) say "Agent Bridge $version installed successfully." ;;
	esac
	print_next_steps
}

main "$@"
