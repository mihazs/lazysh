#!/bin/bash
# A stand-in for the part of Codex 0.174.0 that opening a sub-agent drives: an empty prompt box, `/subagents` offered by the slash menu
# and opened by Enter as the "Subagents" list, Down and Up moving its highlight, Enter showing the highlighted thread (the prompt then
# reads "Viewing sub-agent - direct input is disabled") and Escape closing the list. The screens follow the recordings in
# apps/agent/tests/fixtures/codex-0.174.0-subagents-*.txt. It logs every byte it receives as hex to $1, so a test can assert exactly
# which keys a multiplexer delivered. A lone Escape is told from an arrow key by whether more bytes follow within a moment.
log=$1
stty -echo -icanon -icrnl -ixon -isig
rule=$(printf '─%.0s' $(seq 1 80))
ids=(00000000-0000-4000-8000-000000000001 00000000-0000-4000-8000-000000000002 00000000-0000-4000-8000-000000000003)
names=('Main [default]' /root/alpha_check /root/beta_check)
current=0
highlight=0
typed=''
list=0
draw() {
  printf '\033[2J\033[H  >_ OpenAI Codex (v0.174.0)\n'
  if [ $list = 1 ]; then
    printf '  Subagents\n  Select an agent to watch. alt+← previous, alt+→ next.\n'
    for n in 0 1 2; do
      pointer=' '; [ $highlight = $n ] && pointer='›'
      shown=''; [ $current = $n ] && shown=' (current)'
      printf '%s %s. • %s%s  %s\n' "$pointer" $((n + 1)) "${names[$n]}" "$shown" "${ids[$n]}"
    done
    printf '  enter select · esc back\n'
  else
    shown=$typed
    [ -z "$typed" ] && { [ $current = 0 ] && shown='Ask Codex to do anything' || shown='Viewing sub-agent — direct input is disabled'; }
    printf '%s\n› %s\n%s\n' "$rule" "$shown" "$rule"
    [ "$typed" = /subagents ] && printf "  /subagents  switch between this session's subagents\n"
  fi
}
hex() { printf '%s' "$1" | od -An -tx1 | tr -d ' \n'; }
draw
while IFS= read -rsn1 c; do
  h=$(hex "$c")
  # `read` hands back nothing for the line end it is given, which is what Enter is on the pty.
  [ -z "$c" ] && h=0d
  if [ "$h" = 1b ]; then
    if IFS= read -rsn1 -t 0.2 next; then
      IFS= read -rsn1 third
      h="1b $(hex "$next") $(hex "$third")"
    fi
  fi
  printf '%s ' "$h" >>"$log"
  case "$h" in
    '1b 5b 42') [ $list = 1 ] && [ $highlight -lt 2 ] && highlight=$((highlight + 1)) ;;
    '1b 5b 41') [ $list = 1 ] && [ $highlight -gt 0 ] && highlight=$((highlight - 1)) ;;
    1b) list=0 ;;
    15) typed='' ;;
    0d)
      if [ $list = 1 ]; then
        current=$highlight; list=0
      elif [ "$typed" = /subagents ]; then
        list=1; highlight=$current; typed=''
      else
        typed=''
      fi ;;
    *) [ $list = 0 ] && typed="$typed$c" ;;
  esac
  draw
done
