#!/usr/bin/env bash
set -euo pipefail

[[ ${ANDROID_SERIAL:-} =~ ^emulator-[0-9]+$ ]] || {
  echo 'Expected an owned Android emulator serial' >&2
  exit 2
}

"${ADB:-adb}" -s "$ANDROID_SERIAL" logcat -b events -d -v brief \
  am_proc_start:I am_proc_bound:I am_process_start_timeout:I am_proc_died:I '*:S' |
  awk '
    /^[IWEVD]\/am_(proc_start|proc_bound|process_start_timeout|proc_died)\([[:space:]]*[0-9]+\):[[:space:]]*\[/ {
      tag = substr($0, 3, index($0, "(") - 3)
      tuple = substr($0, index($0, "[") + 1)
      sub(/\].*$/, "", tuple)
      split(tuple, fields, ",")
      name = (tag == "am_proc_start" || tag == "am_process_start_timeout") ? fields[4] : fields[3]
      if (name == "app.lazysh.client" && fields[2] ~ /^[0-9]+$/)
        printf "%s pid=%s\n", tag, fields[2]
    }
  ' | tail -n 32
