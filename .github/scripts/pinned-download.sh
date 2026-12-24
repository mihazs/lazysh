#!/bin/sh
# Usage: pinned-download.sh <sha256> <output> [--github-release-fallback <primary> <asset-api>] <curl arguments...>
# Copy a pinned download from the job's restored cache when the cached bytes still match
# <sha256>; otherwise download it with the caller's curl arguments and cache only matching
# bytes. The caller still verifies <output> against the same pin before using it.
set -eu
sha=$1 output=$2
shift 2
cache=${LAZYSH_PINNED_DOWNLOADS:-${RUNNER_TEMP:?}/lazysh-pinned-downloads}
matches() { printf '%s  %s\n' "$sha" "$1" | sha256sum --check --strict --status 2>/dev/null; }
if matches "$cache/$sha"; then
  cp "$cache/$sha" "$output"
  printf 'pinned download cache hit %s\n' "$sha"
  exit 0
fi
if [ "${1:-}" = --github-release-fallback ]; then
  primary=$2 fallback=$3
  shift 3
  status=0
  response=$(curl --write-out '%{http_code}' "$@" "$primary" -o "$output") || status=$?
  case "$status:$response" in
    0:*) ;;
    22:403)
      printf 'GitHub release download returned HTTP 403; trying its public asset API\n'
      curl "$@" --header 'Accept: application/octet-stream' "$fallback" -o "$output"
      if ! matches "$output"; then
        printf 'GitHub release asset API response did not match the SHA-256 pin\n' >&2
        exit 1
      fi
      ;;
    *) exit "$status" ;;
  esac
elif curl "$@" -o "$output"; then
  :
else
  status=$?
  case "$status" in
    18|28|56)
      [ "${LAZYSH_RESUME_PINNED_DOWNLOAD:-0}" = 1 ] && [ -s "$output" ] || exit "$status"
      # A slow host can outlast several time limits: keep resuming while each attempt adds bytes.
      for resume in 1 2 3 4; do
        size=$(wc -c < "$output")
        printf 'resuming interrupted pinned download\n'
        status=0
        curl --continue-at - "$@" -o "$output" || status=$?
        case "$status" in
          0) break ;;
          18|28|56) [ "$resume" -lt 4 ] && [ "$(wc -c < "$output")" -gt "$size" ] || exit "$status" ;;
          *) exit "$status" ;;
        esac
      done
      ;;
    *) exit "$status" ;;
  esac
fi
if matches "$output"; then
  mkdir -p "$cache"
  cp "$output" "$cache/$sha"
fi
