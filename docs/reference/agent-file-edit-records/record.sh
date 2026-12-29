#!/bin/sh
# Record one agent's session of file changes inside a network-less bubblewrap sandbox.
# Usage: record.sh <claude-code|codex|codex-shell|opencode|gemini|kimi-code> <output directory>
#        record.sh <opencode-goal|kimi-code-goal|grok-goal> <output directory>    (the goal states goals.py records, not file changes;
#        for kimi-code-goal set KIMI_DIR to a directory holding `npm install @moonshot-ai/kimi-code`,
#        for grok-goal set GROK_DIR to a directory holding the `grok` binary of npm `@xai-official/grok-linux-x64`)
# Uses the installed claude, codex and opencode. For gemini set GEMINI_DIR to a directory holding
# `npm install @google/gemini-cli`; for kimi-code set KIMI_DIR to the unpacked release archive.
# Nothing real is read: the sandbox sees /usr read-only, an empty HOME, no network and no host environment.
set -eu
agent=$1
mkdir -p "$2"
out=$(realpath "$2")
here=$(cd "$(dirname "$0")" && pwd)
binds=
script=record.py
for d in /bin /sbin /lib /lib64; do # merged-usr hosts symlink these into /usr
  if [ -L "$d" ]; then binds="$binds --symlink $(readlink "$d") $d"; elif [ -d "$d" ]; then binds="$binds --ro-bind $d $d"; fi
done
case $agent in
  claude-code) binds="$binds --ro-bind /opt/claude-code /opt/claude-code" ;;
  codex*)
    codex=$(readlink -f "$(command -v codex)")
    binds="$binds --ro-bind $codex /opt/bin/codex --ro-bind $(dirname "$codex")/codex-code-mode-host /opt/bin/codex-code-mode-host" ;;
  gemini) binds="$binds --ro-bind ${GEMINI_DIR:?} /opt/gemini" ;;
  kimi-code*) binds="$binds --ro-bind ${KIMI_DIR:?} /opt/kimi" ;;
  grok*) binds="$binds --ro-bind ${GROK_DIR:?} /opt/grok" ;;
  pi) binds="$binds --ro-bind ${PI_DIR:?} /opt/pi" ;;
  copilot-cli) binds="$binds --ro-bind ${COPILOT_DIR:?} /opt/copilot" ;;
  # A uv venv points at its own interpreter by absolute path, so it is bound where it is.
  kimi-cli) binds="$binds --ro-bind ${KIMI_CLI_DIR:?} ${KIMI_CLI_DIR}" ;;
esac
case $agent in *-goal) script=goals.py ;; esac
# shellcheck disable=SC2086
exec bwrap --unshare-all --die-with-parent --ro-bind /usr /usr $binds --ro-bind /etc/passwd /etc/passwd \
  --ro-bind "$here/record.py" /record.py --ro-bind "$here/goals.py" /goals.py --bind "$out" /out --proc /proc --dev /dev --tmpfs /tmp --clearenv \
  --setenv PATH /usr/bin:/opt/bin ${CODEX_MODEL:+--setenv CODEX_MODEL "$CODEX_MODEL"} \
  ${KIMI_CLI_DIR:+--setenv KIMI_CLI_DIR "$KIMI_CLI_DIR"} python3 -B "/$script" "$agent"
