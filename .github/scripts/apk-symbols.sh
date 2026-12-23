#!/bin/sh
# Usage: sh .github/scripts/apk-symbols.sh <release apk>
# A release APK ships stripped native libraries (#5295): exit 1 when one still carries DWARF. readelf reads any ABI.
set -eu
directory=$(mktemp -d)
trap 'rm -rf "$directory"' EXIT
unzip -q "$1" 'lib/*' -d "$directory"
status=0
for library in "$directory"/lib/*/*.so; do
  sections=$(readelf -SW "$library")
  case "$sections" in
    *' .debug_info '*) echo "unstripped: ${library#"$directory"/}" >&2; status=1 ;;
    *) echo "stripped: ${library#"$directory"/}" ;;
  esac
done
exit "$status"
