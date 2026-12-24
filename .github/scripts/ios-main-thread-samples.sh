#!/bin/sh
# Usage: ios-main-thread-samples.sh watch <dir> <process-pattern>   (runs until killed)
#        ios-main-thread-samples.sh report <dir>
# A stalled engine handback leaves no trace inside the app (#2686): sample(1) records what the simulator
# app's main thread was doing meanwhile. `watch` keeps whole samples, `report` prints their main thread.
set -u
dir=$2
case $1 in
watch)
  mkdir -p "$dir"
  n=0
  while :; do
    pid=$(pgrep -f "$3" | head -n 1)
    if [ -n "$pid" ]; then
      n=$((n + 1))
      sample "$pid" 2 10 -mayDie -file "$dir/$n.txt" >>"$dir/sample.log" 2>&1
    fi
    sleep 1
  done
  ;;
report)
  n=1
  while [ -f "$dir/$n.txt" ]; do
    echo "== Main thread, sample $n: $(grep -m1 '^Date/Time:' "$dir/$n.txt")"
    awk '/Thread_[0-9]/ { main = /com\.apple\.main-thread/ } /^Total number|^Binary Images/ { main = 0 } main && ++lines <= 80' "$dir/$n.txt"
    n=$((n + 1))
  done
  if [ "$n" = 1 ]; then
    echo 'No main-thread sample was taken.'
    tail -n 5 "$dir/sample.log" 2>/dev/null
  fi
  ;;
esac
