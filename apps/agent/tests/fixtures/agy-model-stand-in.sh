#!/bin/bash
# A stand-in for the part of `agy` 1.6.4 that a model switch drives, following tests/fixtures/agy-model: an empty prompt box
# offering "? for shortcuts", and `/model <id>` plus Enter answering "Model set to <name>" from the recorded list. It appends
# every character it receives to $1. $2 `draft` shows a typed draft in the prompt box instead of an empty one.
log=$1
list="$(dirname "$0")/agy-model/models.txt"
typed=''
[ "$2" = draft ] && typed='a draft'
stty -echo -icanon -icrnl -ixon min 1 time 0
rule='────────────────────────────────────────'
history=''
draw() {
  footer='esc to cancel'
  [ -z "$typed" ] && footer='? for shortcuts'
  printf '\033[2J\033[HAntigravity CLI 1.6.4\n%s\n%s\n> %s\n%s\n%s' "$history" "$rule" "$typed" "$rule" "$footer"
}
draw
while IFS= read -rsn1 -d '' byte; do
  if [ "$byte" = $'\r' ] || [ "$byte" = $'\n' ]; then
    name=$(awk -F'\t' -v id="${typed#/model }" '$1 == id { print $2 }' "$list")
    [ -n "$name" ] && history=$'> /model\n  ⎿  Model set to '"$name"$'\n'
    typed=''
  else
    printf '%s' "$byte" >>"$log"
    typed+=$byte
  fi
  draw
done
