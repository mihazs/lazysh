#!/bin/sh
# Record one agent's session of file changes, or Claude Code's rewind restore screens, in the recorders' sandbox.
# Usage: record.sh <claude-code|claude-rewind|codex|codex-shell|opencode|gemini|kimi-code|grok-build> <output directory>
#        record.sh <claude-code-goal|codex-goal|opencode-goal|kimi-code-goal|grok-goal> <output directory>
#        (the goal states goals.py records, not file changes;
#        for kimi-code-goal set KIMI_DIR to a directory holding `npm install @moonshot-ai/kimi-code`,
#        for grok-build and grok-goal set GROK_DIR to a directory holding the `grok` binary of npm `@xai-official/grok-linux-x64`)
# Uses the installed claude, codex and opencode. For gemini set GEMINI_DIR to a directory holding
# `npm install @google/gemini-cli`; for kimi-code set KIMI_DIR to the unpacked release archive.
set -eu
agent=$1
mkdir -p "$2"
out=$(realpath "$2")
here=$(cd "$(dirname "$0")" && pwd)
binds=
case $agent in
  claude-code*) binds="--ro-bind /opt/claude-code /opt/claude-code" ;;
  claude-rewind) binds="--ro-bind /opt/claude-code /opt/claude-code --ro-bind $here/rewind.py /rewind.py"; script=rewind.py ;;
  codex*)
    codex=$(readlink -f "$(command -v codex)")
    binds="--ro-bind $codex /opt/bin/codex --ro-bind $(dirname "$codex")/codex-code-mode-host /opt/bin/codex-code-mode-host" ;;
  gemini) binds="--ro-bind ${GEMINI_DIR:?} /opt/gemini" ;;
  kimi-code*) binds="--ro-bind ${KIMI_DIR:?} /opt/kimi" ;;
  grok*) binds="--ro-bind ${GROK_DIR:?} /opt/grok" ;;
  pi) binds="--ro-bind ${PI_DIR:?} /opt/pi" ;;
  copilot-cli) binds="--ro-bind ${COPILOT_DIR:?} /opt/copilot" ;;
  # A uv venv points at its own interpreter by absolute path, so it is bound where it is.
  kimi-cli) binds="--ro-bind ${KIMI_CLI_DIR:?} ${KIMI_CLI_DIR}" ;;
esac
case $agent in *-goal) script=goals.py; binds="$binds --ro-bind $here/goals.py /goals.py" ;; esac
setenv="${CODEX_MODEL:+--setenv CODEX_MODEL $CODEX_MODEL} ${KIMI_CLI_DIR:+--setenv KIMI_CLI_DIR $KIMI_CLI_DIR}"
. "$here/../agent-recording/sandbox.sh"
