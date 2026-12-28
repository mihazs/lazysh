# Shared by the model dialog stand-ins: a raw terminal that logs every byte it receives as hex to $1 and collects it in $buf.
# The script that sources this defines frame().
log=$1
stty -echo -icanon -icrnl -ixon min 1 time 0
# One write per screen: a poll between the forks of a line-by-line redraw read a half-drawn dialog as a closed one on a loaded runner.
draw() { out=$(frame); printf '%s' "$out"; }
buf=''
receive() {
  byte=$(dd bs=1 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n')
  [ -z "$byte" ] && exit 0
  printf '%s ' "$byte" >>"$log"
  buf="$buf$byte"
}
