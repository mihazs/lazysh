#!/bin/bash
# Test-only stand-in for an agent that has a list dialog open (tmux_pick_fixture.rs). It draws the recorded screen it is given
# (the approval prompt of Codex 0.167.0, the permission panel of OpenCode 2.6.7, the question panel of Grok Build 1.0.116 or the approval of Kimi Code 2.11.0, drawn in a real tmux pane), moves the `›` (Kimi's `▶`) with Up and Down, logs Left and Right (the question dialog's page keys), and logs every key and the row
# Enter takes. No provider, network or account is used.
screen=$1 log=$2 copies=${3:-1} at=1
# The status panel's right-aligned version, which the copy result (23 columns longer) takes the place of.
version='                       v0.180.0' result='                       v0.180.0'
note() { printf '%s\n' "$1" >> "$log"; }
draw() {
  printf '\033[2J\033[H'
  for _ in $(seq "$copies"); do
    while IFS= read -r line; do
      if [[ $line =~ ^(›|\ )\ ([0-9])\.\ (.*)$ ]]; then
        mark=' '; [[ ${BASH_REMATCH[2]} == "$at" ]] && mark='›'
        printf '%s %s. %s\r\n' "$mark" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
      elif [[ $line =~ ^\ \ \ (▶|\ )\ ([0-9])\.\ (.*)$ ]]; then
        mark=' '; [[ ${BASH_REMATCH[2]} == "$at" ]] && mark='▶'
        printf '   %s %s. %s\r\n' "$mark" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"
      else
        printf '%s\r\n' "${line/"$version"/$result}"
      fi
    done < "$screen"
  done
}
stty raw -echo
draw
note READY
while IFS= read -rsn1 -d '' key; do
  case $key in
    # Copy all as Codex does it inside tmux: `load-buffer -w` sends OSC 52 to the attached client, and the title says so.
    c) note COPY
      printf '>_ OpenAI Codex stand-in status' | tmux load-buffer -w -
      result='Sent Whole status · try pasting'
      draw ;;
    $'\r' | $'\n') note "CHOSE $at"; printf '\033[2J\033[H• You chose option %s\r\n' "$at"; sleep 60; exit ;;
    $'\e')
      next=
      IFS= read -rsn1 -d '' -t 0.3 next
      if [[ -z $next ]]; then note ESC; continue; fi
      IFS= read -rsn1 -d '' -t 0.3 arrow
      case $arrow in
        A) ((at > 1)) && at=$((at - 1)); draw; note "UP $at" ;;
        B) ((at < 3)) && at=$((at + 1)); draw; note "DOWN $at" ;;
        D) note LEFT ;;
        C) note RIGHT ;;
      esac ;;
  esac
done
