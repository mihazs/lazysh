#!/bin/sh
# A stand-in for the part of Claude Code 2.1.326 that a model switch drives: an empty prompt box, `/model` plus Enter opening the
# "Select model" dialog, Down and Left/Right moving the highlight and the effort, and `s` answering "for this session only".
# It logs every byte it receives as hex to $1, so a test can assert exactly which keys a multiplexer delivered. $2 `draft` shows a
# typed draft in the prompt box instead of an empty one. The screens follow the recordings in apps/client/src/test/agentDialogs.
log=$1
draft=''
[ "$2" = draft ] && draft='hello'
stty -echo -icanon -icrnl -ixon min 1 time 0
rule=''
i=0
while [ $i -lt 40 ]; do rule="$rule─"; i=$((i + 1)); done
efforts='low medium high'
effort=3
highlight=1
current=1
open=0
history=''
name() { if [ "$1" = 1 ]; then echo 'Opus 5.5'; else echo 'Sonnet 5.5'; fi; }
level() { echo "$efforts" | cut -d' ' -f"$1"; }
frame() {
  printf '\033[2J\033[H'
  if [ $open = 1 ]; then
    printf '   Select model\n   Switch between Claude models.\n'
    for n in 1 2; do
      pointer=' '; [ $highlight = $n ] && pointer='❯'
      tick=''; [ $current = $n ] && tick=' ✔'
      printf '   %s %s.  %s%s           A model\n' "$pointer" "$n" "$(name $n)" "$tick"
    done
    printf '   ● %s effort ←/→ to adjust\n' "$(level $effort)"
    printf '   Enter to set as default · s to use this session only · Esc to cancel\n'
  else
    printf 'Claude Code v2.1.326\n'
    [ -n "$history" ] && printf '%s\n' "$history"
    printf '%s\n❯ %s\n%s\n  ● %s · /effort\n' "$rule" "$draft" "$rule" "$(level $effort)"
  fi
}
# One write per screen: a poll between the forks of a line-by-line redraw read a half-drawn dialog as a closed one on a loaded runner.
draw() { out=$(frame); printf '%s' "$out"; }
draw
buf=''
while :; do
  byte=$(dd bs=1 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n')
  [ -z "$byte" ] && exit 0
  printf '%s ' "$byte" >>"$log"
  buf="$buf$byte"
  case "$buf" in
    *2f6d6f64656c0d) open=1; highlight=$current; buf=''; draw ;;
    *1b5b42) [ $open = 1 ] && highlight=$((highlight % 2 + 1)); buf=''; draw ;;
    *1b5b44) [ $open = 1 ] && [ $effort -gt 1 ] && effort=$((effort - 1)); buf=''; draw ;;
    *1b5b43) [ $open = 1 ] && [ $effort -lt 3 ] && effort=$((effort + 1)); buf=''; draw ;;
    *73)
      if [ $open = 1 ]; then
        open=0; current=$highlight
        history="❯ /model
  ⎿  Set model to $(name $current) for this session only with $(level $effort) effort"
        draw
      fi
      buf='' ;;
  esac
done
