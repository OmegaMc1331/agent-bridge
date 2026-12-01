#!/usr/bin/env bash
# Package a release binary the way GitHub releases ship it.
#
#   scripts/package-release.sh <tag> <target> <binary> <output dir>
#
# Prints the path of the archive it wrote.
set -euo pipefail

if [ $# -ne 4 ]; then
  echo "usage: $0 <tag> <target> <binary> <output dir>" >&2
  exit 2
fi

tag=$1
target=$2
binary=$3
output=$4
name="agent-bridge-${tag}-${target}"
root=$(cd "$(dirname "$0")/.." && pwd)

mkdir -p "$output"
output=$(cd "$output" && pwd)
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
mkdir "$staging/$name"
cp "$binary" "$root/README.md" "$root/LICENSE" "$root/CHANGELOG.md" "$staging/$name/"
chmod 755 "$staging/$name/$(basename "$binary")"

cd "$staging"
case "$target" in
*windows*)
  7z a -tzip "$output/$name.zip" "$name" >/dev/null
  echo "$output/$name.zip"
  ;;
*)
  tar -czf "$output/$name.tar.gz" "$name"
  echo "$output/$name.tar.gz"
  ;;
esac
