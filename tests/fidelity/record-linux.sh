#!/usr/bin/env bash
set -euo pipefail

out_dir="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

cols=100
rows=30
seq -f "sample line %03g with some text to scroll through" 1 400 > sample.txt
cp "$out_dir/curses_demo.py" demo.py

strip_script_framing() {
  python3 - "$1" "$2" <<'PY'
import sys
data = open(sys.argv[1], "rb").read()
data = data[data.index(b"\n") + 1:]
footer = data.rfind(b"\nScript done on ")
if footer != -1:
    data = data[:footer]
open(sys.argv[2], "wb").write(data)
PY
}

record() {
  local name="$1" description="$2" command="$3" input="$4"
  bash -c "$input" | script -q -E never -O raw.bin \
    -c "stty cols $cols rows $rows; export TERM=xterm-256color LANG=C.UTF-8; $command" > /dev/null
  strip_script_framing raw.bin "$out_dir/$name.bin"
  printf '{"file":"%s.bin","cols":%d,"rows":%d,"source":"%s"}\n' \
    "$name" "$cols" "$rows" "$description" > "$out_dir/$name.json"
  rm -f raw.bin
}

record vim "vim 9: insert, number, vertical split, scroll, quit" \
  "vim -u NONE -N -c 'syntax on' sample.txt" \
  "sleep 0.8; printf 'ggOheader inserted by test\\033'; sleep 0.3; printf ':set number\\r'; sleep 0.3; printf ':vsplit\\r'; sleep 0.3; printf '120G'; sleep 0.3; printf '\\027l'; sleep 0.2; printf '40Gzz'; sleep 0.3; printf ':qa!\\r'; sleep 0.6"

record less "less: page down, search, page up, quit" \
  "less -R sample.txt" \
  "sleep 0.6; printf ' '; sleep 0.2; printf ' '; sleep 0.2; printf '/line 250\\r'; sleep 0.3; printf 'b'; sleep 0.3; printf 'q'; sleep 0.4"

record nano "nano: type text, cut line, exit without saving" \
  "nano --ignorercfiles sample.txt" \
  "sleep 0.8; printf 'typed in nano'; sleep 0.2; printf '\\013'; sleep 0.2; printf '\\030'; sleep 0.3; printf 'n'; sleep 0.5"

record top "top: two refreshes, then quit" \
  "top -d 0.5" \
  "sleep 1.4; printf 'q'; sleep 0.4"

record curses "python curses: colors, ACS line drawing, wide characters, scrolling window" \
  "python3 demo.py" \
  "sleep 2.5; printf 'x'; sleep 0.5"

record whiptail "whiptail message box" \
  "whiptail --title 'Agent Bridge' --yesno 'Restore this terminal?' 10 50" \
  "sleep 0.8; printf '\\t'; sleep 0.2; printf '\\r'; sleep 0.4"

record tmux "tmux: split panes, status bar, scroll regions" \
  "tmux -L fidelity -f /dev/null new-session 'for i in \$(seq 1 80); do echo pane-one \$i; done; sleep 30'" \
  "sleep 1.0; printf '\\002%%'; sleep 0.6; printf 'for i in \$(seq 1 50); do echo pane-two \$i; done\\r'; sleep 0.8; printf '\\002\"'; sleep 0.6; printf 'printf \"\\\\033[1;33mcolored\\\\033[0m\\\\n\"\\r'; sleep 0.6; printf '\\002&'; sleep 0.3; printf 'y'; sleep 0.6"

ls -l "$out_dir"/*.bin
