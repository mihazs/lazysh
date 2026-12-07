#!/bin/sh
# Usage: retry-zig-fetch.sh <command...>
# Run <command>, a Cargo build whose build script runs `zig build`, and run it again when
# Zig failed to download or unpack a hash-pinned dependency: at most LAZYSH_FETCH_ATTEMPTS
# runs in all (default 3), LAZYSH_FETCH_DELAY seconds apart (default 20). Any other failure,
# such as a compile error or a package hash mismatch, is returned at once, and every
# attempt's output stays in the log so the original failure remains visible. Zig checks each
# package against its pinned hash on every run, so a retry never weakens that check. Moon
# failing to load a pinned toolchain plugin from ghcr.io ("Failed to load plugin from
# ghcr.io/... registry", seen once as "Not authorized" while an anonymous pull of the same
# manifest answered 200) is retried the same way, and its warning quotes the registry error
# (at most 200 characters, the log's own text, no environment or credentials) so a transient
# response can be told from rejected credentials.
set -u
attempts=${LAZYSH_FETCH_ATTEMPTS:-3} delay=${LAZYSH_FETCH_DELAY:-20}
work=$(mktemp -d) || exit
trap 'rm -rf "$work"' EXIT
transient="HTTP response read failure|invalid HTTP response|bad HTTP response code: '5|unable to connect to server|unable to unpack tarball to temporary directory: ReadFailed"
registry="Failed to load plugin from ghcr\\.io/"
attempt=1
while :; do
  { "$@" 2>&1; echo $? > "$work/status"; } | tee "$work/log"
  status=$(cat "$work/status")
  if [ "$status" -eq 0 ] || [ "$attempt" -ge "$attempts" ]; then exit "$status"; fi
  if grep -Eq "$transient" "$work/log"; then what="Zig dependency download"
  elif reason=$(grep -Em1 -A1 "$registry" "$work/log"); then
    what="Moon toolchain plugin registry request ($(printf '%s' "$reason" | tr '\n' ' ' | cut -c1-200))"
  else exit "$status"; fi
  printf '::warning::%s failed on attempt %s of %s; retrying in %s seconds\n' "$what" "$attempt" "$attempts" "$delay"
  sleep "$delay"
  attempt=$((attempt + 1))
done
