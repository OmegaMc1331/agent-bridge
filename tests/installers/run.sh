#!/usr/bin/env bash
# Run the install.sh and uninstall.sh tests once with each POSIX shell found
# on this system.
set -euo pipefail

cd "$(dirname "$0")/../.."

shells=(sh)
seen=" $(readlink -f "$(command -v sh)") "
for shell in dash bash ksh "busybox sh" "zsh --emulate sh"; do
  program="$(command -v "${shell%% *}" || true)"
  [ -n "$program" ] || continue
  resolved="$(readlink -f "$program")"
  if [ "${shell%% *}" != busybox ] && [[ "$seen" == *" $resolved "* ]]; then
    continue
  fi
  seen="$seen$resolved "
  shells+=("$shell")
done

failed=()
for shell in "${shells[@]}"; do
  echo "== install.sh with $shell"
  if ! INSTALLER=sh INSTALLER_SHELL="$shell" node --test --test-concurrency=1 --test-reporter=spec tests/installers/*.test.mjs; then
    failed+=("$shell")
  fi
done

if [ "${#failed[@]}" -gt 0 ]; then
  echo "install.sh tests failed with: ${failed[*]}" >&2
  exit 1
fi
echo "install.sh tests passed with: ${shells[*]}"
