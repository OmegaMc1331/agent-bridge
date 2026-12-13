#!/usr/bin/env bash
# The runs of the Browser engines workflow (.github/workflows/webkit.yml), from web/.
#   engine-runs.sh n07|renderer|suite <browser>
# Each Playwright run writes a JSON report into ../engine; scripts/engine-summary.mjs counts what
# passed and failed in all of them. Repetitions stop being started once DEADLINE_MINUTES have passed,
# and the summary says how many ran.
set -uo pipefail
job="$1"
browser="$2"
out="../engine"
mkdir -p "$out"
deadline=$(( $(date +%s) + ${DEADLINE_MINUTES:-310} * 60 ))
label="${LABEL:-local}"

run() {
  local name="$1"
  shift
  PLAYWRIGHT_JSON_OUTPUT_NAME="$out/$name.json" npx playwright test "$@" --project="$browser" \
    --reporter=line,json > "$out/$name.log" 2>&1
  local status=$?
  if [ "$status" -ne 0 ] && [ -d test-results ]; then
    mkdir -p "$out/failures/$name"
    cp -r test-results/. "$out/failures/$name/" 2> /dev/null || true
  fi
  return "$status"
}

case "$job" in
  n07)
    total="${REPETITIONS:-100}"
    done_runs=0
    chunk=0
    while [ "$done_runs" -lt "$total" ] && [ "$(date +%s)" -lt "$deadline" ]; do
      chunk=$((chunk + 1))
      size=$(( total - done_runs < 10 ? total - done_runs : 10 ))
      run "n07-$label-$chunk" e2e/reconstruction.spec.ts --repeat-each="$size" || true
      done_runs=$((done_runs + size))
      echo "N-07: $done_runs of $total repetitions started"
    done
    ;;
  renderer)
    AGENT_BRIDGE_E2E_RENDERER=1 run "renderer-$label-$browser" e2e/renderer.spec.ts || true
    grep -h "renderer findings" "$out/renderer-$label-$browser.log" || true
    ;;
  suite)
    total="${SUITE_RUNS:-5}"
    for index in $(seq 1 "$total"); do
      if [ "$(date +%s)" -ge "$deadline" ]; then
        echo "The suite: stopped before run $index, the time is up"
        break
      fi
      run "suite-$label-$index" || true
      # WebKit's own reports that WebGL ran out of memory, as the pages' console showed them.
      echo "suite run $index: $(grep -c -i 'out of memory' "$out/suite-$label-$index.log" || true) lines mention running out of memory"
    done
    ;;
  *)
    echo "unknown job $job" >&2
    exit 2
    ;;
esac
node ../scripts/engine-summary.mjs "$out" | tee "$out/summary-$job-$label-$browser.txt"
