#!/bin/sh
# A stand-in for the part of Kimi Code 2.11.0 that a model switch drives: an empty prompt box, `/model` plus Enter opening the
# "Select a model" dialog with one model, and Alt+S applying it for this session only. It logs every byte it receives as hex to
# $1. Alt+S is accepted in both encodings a multiplexer may deliver: `ESC s` and the kitty protocol's `CSI 115;3u`.
. "$(dirname "$0")/model-dialog-stand-in.sh"
open=0
shown=''
frame() {
  printf '\033[2J\033[H'
  if [ $open = 1 ]; then
    printf '  Select a model\n  Tab toggle provider · ↑↓ navigate · Alt+S session-only\n\n'
    printf '   ❯ Standin Alpha  mock ← current\n\n  Thinking\n   [ On ]\n'
  else
    printf 'Welcome to Kimi Code!\n ╭──────────╮\n │ >        │\n ╰──────────╯\n Standin Alpha%s  ~/proj\n context: 0%%\n' "$shown"
  fi
}
draw
while :; do
  receive
  case "$buf" in
    *2f6d6f64656c) printf '\033[3;6H/model' ;;
    *2f6d6f64656c0d) open=1; buf=''; draw ;;
    *1b73 | *1b5b3131353b3375)
      if [ $open = 1 ]; then open=0; shown=' thinking'; buf=''; draw; fi ;;
  esac
done
