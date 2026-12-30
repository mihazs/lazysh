#!/bin/sh
# Record one agent's hooks, skills and sub-agents, and its screen, in the recorders' sandbox.
# Usage: record.sh <claude-code|copilot-cli> <output directory>
# Uses the installed claude. For copilot-cli set COPILOT_DIR to the platform package of
# `npm install @github/copilot` (node_modules/@github/copilot-linux-x64). Needs tmux.
set -eu
agent=$1
mkdir -p "$2"
out=$(realpath "$2")
here=$(cd "$(dirname "$0")" && pwd)
case $agent in
  claude-code) binds="--ro-bind /opt/claude-code /opt/claude-code" ;;
  copilot-cli) binds="--ro-bind ${COPILOT_DIR:?} /opt/copilot" ;;
esac
. "$here/../agent-recording/sandbox.sh"
