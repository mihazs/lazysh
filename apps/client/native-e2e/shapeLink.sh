#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Runs a measurement behind a delayed loopback link: shapeLink.sh RTT_MS command...
# Needs CAP_NET_ADMIN in a private network namespace. The command runs without it (nested bwrap refuses capabilities),
# so a helper that keeps it applies the delay once the case names its SSH ports.
rtt=$1; shift
ip link set lo up
export LAZYSH_MEASURE_PORTS="/tmp/lazysh-measure-ports-$(cat /proc/sys/kernel/random/uuid)" LAZYSH_MEASURE_RTT_MS="$rtt"
(
  while [ ! -f "$LAZYSH_MEASURE_PORTS" ]; do sleep 0.2; done
  # Only the SSH ports go through the delaying band, so WebDriver stays unshaped and the band counts SSH bytes.
  tc qdisc add dev lo root handle 1: prio
  tc qdisc add dev lo parent 1:3 handle 30: netem delay "$((rtt / 2))ms" limit 100000
  for port in $(cat "$LAZYSH_MEASURE_PORTS"); do
    for side in sport dport; do tc filter add dev lo parent 1: protocol ip u32 match ip "$side" "$port" 0xffff flowid 1:3; done
  done
  mv "$LAZYSH_MEASURE_PORTS" "$LAZYSH_MEASURE_PORTS.done"
) &
helper=$!
setpriv --inh-caps=-all --ambient-caps=-all "$@"
status=$?
kill "$helper" 2>/dev/null
rm -f "$LAZYSH_MEASURE_PORTS.done"
exit "$status"
