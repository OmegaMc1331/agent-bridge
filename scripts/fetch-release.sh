#!/usr/bin/env bash
# Download one archive of a published release with its SHA256SUMS, and check it.
#
#   scripts/fetch-release.sh <tag> <target> <output dir>
set -euo pipefail

if [ $# -ne 3 ]; then
  echo "usage: $0 <tag> <target> <output dir>" >&2
  exit 2
fi

tag=$1
target=$2
output=$3
case "$target" in
*windows*) name="agent-bridge-${tag}-${target}.zip" ;;
*) name="agent-bridge-${tag}-${target}.tar.gz" ;;
esac
base="https://github.com/OmegaMc1331/agent-bridge/releases/download/${tag}"

mkdir -p "$output"
cd "$output"
curl -fsSL --retry 3 -o SHA256SUMS "$base/SHA256SUMS"
curl -fsSL --retry 3 -o "$name" "$base/$name"
expected=$(grep -F "  $name" SHA256SUMS | cut -d ' ' -f 1)
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum "$name" | cut -d ' ' -f 1)
else
  actual=$(shasum -a 256 "$name" | cut -d ' ' -f 1)
fi
if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
  echo "$name does not match SHA256SUMS" >&2
  exit 1
fi
echo "$output/$name"
