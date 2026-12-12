#!/usr/bin/env bash
# Download the published archive of a release for this machine, check it against the release's
# SHA256SUMS, unpack it, and print the path of its agent-bridge binary. The archive's and the
# binary's SHA-256 and the binary's version go to standard error, for the record.
#
#   scripts/use-published-binary.sh <tag> <output dir>
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 <tag> <output dir>" >&2
  exit 2
fi
tag=$1
output=$2
if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]; then
  echo "not a release tag: $tag" >&2
  exit 2
fi

target="$(rustc -vV | sed -n 's/^host: //p')"
archive=$(bash "$(dirname "$0")/fetch-release.sh" "$tag" "$target" "$output")
case "$archive" in
*.zip) 7z x -y -o"$output" "$archive" > /dev/null ;;
*) tar -xzf "$archive" -C "$output" ;;
esac
suffix=""
case "$target" in *windows*) suffix=".exe" ;; esac
binary="$(cd "$output" && pwd)/agent-bridge-$tag-$target/agent-bridge$suffix"
# Git Bash paths (/d/a/...) mean nothing to Windows programs such as Node.
if command -v cygpath > /dev/null; then binary=$(cygpath -m "$binary"); fi

sha() {
  if command -v sha256sum > /dev/null; then sha256sum "$1" | cut -d ' ' -f 1; else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}
{
  echo "published $tag for $target"
  echo "archive $(basename "$archive") sha256 $(sha "$archive")"
  echo "binary sha256 $(sha "$binary")"
  echo "version $("$binary" --version)"
} >&2
echo "$binary"
