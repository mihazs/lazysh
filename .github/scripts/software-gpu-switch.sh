#!/bin/sh
# Usage: software-gpu-switch.sh <present|absent> <liblazysh_lib.so | app.apk>...
# Checks the built artifact, not the source, for the Android debug switches of the native terminal: the one that lets it draw on a CPU
# rasterizer (native_renderer.rs) and the one that makes the core refuse to open (terminal_core.rs, the JNI entry point of
# NativeCreateFailure, #2379); both exist only in a debug build on Android. Every library named, or every liblazysh_lib.so inside an
# APK, must carry both names when `present` and neither when `absent`. `present` on the debug libraries is the control that keeps
# `absent` on the release APK from passing because the name was renamed. Fails when it finds no library.
set -eu
want=$1
shift
names="LAZYSH_NATIVE_TERMINAL_SOFTWARE_GPU Java_app_lazysh_client_NativeCreateFailure_swap"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
checked=0
check() { # <label> <file>
  for name in $names; do
    if grep -aqF "$name" "$2"; then found=present; else found=absent; fi
    echo "$1: $name $found"
    [ "$found" = "$want" ] || { echo "$1: the switch $name is $found, it must be $want" >&2; exit 1; }
  done
  checked=$((checked + 1))
}
for artifact; do
  case "$artifact" in
    *.apk)
      unzip -Z1 "$artifact" | grep -E '^lib/[^/]+/liblazysh_lib[.]so$' > "$tmp/entries" || true
      while IFS= read -r entry; do
        unzip -p "$artifact" "$entry" > "$tmp/library"
        check "$artifact $entry" "$tmp/library"
      done < "$tmp/entries"
      ;;
    *) [ -f "$artifact" ] || { echo "No library at $artifact" >&2; exit 1; }; check "$artifact" "$artifact" ;;
  esac
done
[ "$checked" -gt 0 ] || { echo "No liblazysh_lib.so to check" >&2; exit 1; }
