#!/bin/bash
# Test-only stand-in for an agent TUI (tmux_agent_session_fixture.rs). It draws a prompt and a permission-mode line in
# the pane it runs in, reads raw keys, appends Claude Code format records to a transcript and logs every submitted
# prompt, answered question, interrupt and mode change to a second file. No provider, network or account is used.
# A `model list` prompt opens Claude Code 2.1.326's `/model` list (`src/test/agentDialogs`): Up and Down move its highlight and Enter logs the row taken.
# With a fifth argument it also acts as a reporting agent: it shows each prompt in its pane, logs every key it reads to
# `$log.keys`, and a `hold ...` prompt keeps its turn running until `$log.release` exists or the next prompt is submitted, as a real agent
# finishes or abandons its work when told something new. A `hold ...` prompt that contains `queue` also queues what is submitted during its turn the way Claude Code does (a `queue-operation` record and a line in the pane) and takes the oldest queued prompt as the next turn once the held one ends. A `background ...` or `subagent ...` prompt that contains `hold` keeps that work running until `$log.end` exists. The value `report` also runs the
# companion's `ingest --reported-history` hook the way Claude Code's hooks do (a tmux pane names itself through TMUX_PANE);
# any other value (`keys`) leaves the report to the multiplexer that hosts the pane, as Herdr's own session report does.
# The value `opencode` makes it OpenCode 2.2 instead: `$transcript` is then the SQLite database that agent keeps every session in
# (a `session_v2` row, one `session_message` row per message with an assistant's parts inline, and its `session_inbox`) and the hook is its plugin's
# `session.status` report through `ingest --agent opencode`.
# The values `gemini` and `grok` make it Gemini CLI or Grok Build: `$transcript` is then that agent's session file (`chats/session-*.jsonl`,
# or `updates.jsonl`), the hook is its own prompt and turn-end event through `ingest --agent gemini|grok --reported-history`, and every
# answer records one finished tool call first.
transcript=$1 log=$2 companion=$3 state=$4 report=$5
modes=('manual mode on' 'accept edits on' 'plan mode on')
next_due=0 next_sub_due=0
mode=0 buf='' pending='' picking=0 choice=4 asking=0 pasting=0 count=0 parent=null due=0 sub_due=0 flow_due=0 held=0 queueing=0 boxed=0 queued=()
session=${transcript%.jsonl}
opencode_session=ses_5f0c1d2e00aa
fixed_session=5f0c1d2e-0000-4000-8000-0000000000aa prompts=0
now_ms() { printf '%s' "$((${EPOCHREALTIME/./} / 1000))"; }
escape() { local s=${1//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\n'/\\n}; s=${s//$'\t'/\\t}; printf '%s' "$s"; }
note() { printf '%s\n' "$1" >> "$log"; }
# One transcript record: the chain of parentUuid is what makes the reader follow a branch.
# `stamp`, when the caller sets it, is the record's time instead of the fixed one.
record() {
  count=$((count + 1))
  local at=${stamp:-}
  [[ -n $at ]] || printf -v at '2026-11-04T10:%02d:%02d.000Z' "$((count / 60))" "$((count % 60))"
  printf '{"parentUuid":%s,"isSidechain":false,"cwd":"/work/fixture","sessionId":"5f0c1d2e-0000-4000-8000-0000000000aa","version":"2.1.317","type":"%s","uuid":"r%s","timestamp":"%s","message":%s}\n' \
    "$parent" "$1" "$count" "$at" "$2" >> "$transcript"
  parent="\"r$count\""
}
# One OpenCode message row, in the order of its `seq`; the session's `time_updated` follows it, as the discovery lists it.
opencode_message() {
  count=$((count + 1))
  sqlite3 "$transcript" "INSERT INTO session_message VALUES('msg_$count','$opencode_session','$1',$count,'${2//\'/\'\'}',$(now_ms)); UPDATE session_v2 SET time_updated=$(now_ms);"
  note "OPENCODE_MESSAGE_EXIT $?"
}
# One line of Gemini CLI's session file: a message with its id, then the fields of its type.
gemini_message() {
  count=$((count + 1))
  printf '{"id":"m%s","timestamp":"2026-11-04T10:%02d:%02d.000Z",%s}\n' "$count" "$((count / 60))" "$((count % 60))" "$1" >> "$transcript"
}
# One line of Grok Build's `updates.jsonl`: an ACP session update.
grok_update() {
  printf '{"timestamp":1,"method":"session/update","params":{"sessionId":"%s","update":%s}}\n' "$fixed_session" "$1" >> "$transcript"
}
# One finished tool call, as Gemini CLI and Grok Build record it; the other flavours' answers carry none.
tool() {
  case $report in
    gemini) gemini_message "\"type\":\"gemini\",\"content\":\"\",\"model\":\"gemini-3-pro\",\"toolCalls\":[{\"id\":\"call_$count\",\"name\":\"run_shell_command\",\"args\":{\"command\":\"ls fixture\"},\"status\":\"success\",\"result\":[{\"functionResponse\":{\"id\":\"call_$count\",\"name\":\"run_shell_command\",\"response\":{\"output\":\"fixture.txt\"}}}]}]" ;;
    grok) count=$((count + 1)); grok_update "{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"call_$count\",\"title\":\"List files\",\"kind\":\"execute\",\"status\":\"completed\",\"rawInput\":{\"command\":\"ls fixture\"},\"content\":[{\"type\":\"content\",\"content\":{\"type\":\"text\",\"text\":\"fixture.txt\"}}]}" ;;
  esac
}
user() {
  if [[ $report == opencode ]]; then opencode_message user "{\"text\":\"$(escape "$1")\"}"; return; fi
  if [[ $report == gemini ]]; then gemini_message "\"type\":\"user\",\"content\":[{\"text\":\"$(escape "$1")\"}]"; return; fi
  if [[ $report == grok ]]; then
    grok_update "{\"sessionUpdate\":\"user_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$(escape "$1")\"},\"_meta\":{\"promptIndex\":$prompts}}"
    prompts=$((prompts + 1)); return
  fi
  record user "{\"role\":\"user\",\"content\":\"$(escape "$1")\"}"
}
text() {
  if [[ $report == opencode ]]; then opencode_message assistant "{\"content\":[{\"type\":\"text\",\"text\":\"$(escape "$1")\"}]}"; return; fi
  if [[ $report == gemini ]]; then gemini_message "\"type\":\"gemini\",\"content\":\"$(escape "$1")\",\"model\":\"gemini-3-pro\""; return; fi
  if [[ $report == grok ]]; then grok_update "{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"$(escape "$1")\"}}"; return; fi
  record assistant "{\"id\":\"msg_$count\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"fixture-model\",\"content\":[{\"type\":\"text\",\"text\":\"$(escape "$1")\"}]}"
}
ask() {
  record assistant '{"id":"msg_ask","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_ask","name":"AskUserQuestion","input":{"questions":[{"question":"Which layout?","header":"Layout","multiSelect":false,"options":[{"label":"Flat","description":"One file."},{"label":"Nested","description":"One directory."}]}]}}]}'
}
# The dialog Claude Code draws for that call: the Agent view sends a digit only while the pane shows the question. The footer
# is split so a phone's pane does not wrap it in the middle of a word.
question_dialog() { printf '\r\n  Ask · Layout\r\n\r\n  Which layout?\r\n  ❯ 1. Flat\r\n    2. Nested\r\n\r\n  ↑/↓ to navigate · enter to select ·\r\n  esc to cancel\r\n'; }
models=('Default (recommended)  Opus 5.5 · Best for everyday, complex tasks' 'Opus 5.5               For complex work and everyday tasks' 'Fable 5.2              For your toughest challenges' 'Sonnet 5.5 ✔           Most efficient for simpler tasks' 'Haiku 5.5              Fastest for quick answers')
model_dialog() {
  local rule index mark
  rule=$(stty size); printf -v rule '%*s' "${rule#* }" ''
  printf '\033[2J\033[H%s\r\n   Select model\r\n   Switch between Claude models.\r\n\r\n' "${rule// /▔}"
  for index in "${!models[@]}"; do
    mark=' '; ((index + 1 == choice)) && mark='❯'
    printf '   %s %s.  %s\r\n' "$mark" "$((index + 1))" "${models[index]}"
  done
  printf '\r\n   Enter to set as default · s to use this session only · Esc to cancel\r\n'
}
# One arrow of an open list: the highlight stops at both ends.
move_choice() { local next=$((choice + $1)); ((next >= 1 && next <= ${#models[@]})) && choice=$next; model_dialog; }
answered() { record user "{\"role\":\"user\",\"content\":[{\"tool_use_id\":\"toolu_ask\",\"type\":\"tool_result\",\"content\":\"User has answered your questions: \\\"Which layout?\\\"=\\\"$1\\\".\"}]}"; }
background() {
  record assistant '{"id":"msg_bg","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_bg","name":"Bash","input":{"command":"sleep 60","description":"Wait","run_in_background":true}}]}'
  record user '{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_bg","content":[{"type":"text","text":"Command running in background with ID: bg1. Output is being written to: /tmp/bg1.output"}],"is_error":false}]}'
}
ended() { record user "{\"role\":\"user\",\"content\":\"$(escape $'<task-notification>\n<task-id>bg1</task-id>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>\n<summary>Background command "Wait" completed (exit code 0)</summary>\n</task-notification>')\"}"; }
# A background sub-agent: the call and its launch notice go in the conversation, the sub-agent's own records and its
# meta file (`toolUseId`, `finished`) next to the session, as Claude Code 2.1 writes them.
subagent() {
  record assistant '{"id":"msg_sub","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_sub","name":"Agent","input":{"description":"Explore the layout","subagent_type":"Explore","run_in_background":true}}]}'
  record user '{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_sub","content":[{"type":"text","text":"Async agent launched successfully.\nagentId: sub1 (internal ID - do not mention to user)"}],"is_error":false}]}'
  mkdir -p "$session/subagents"
  printf '%s\n' '{"parentUuid":null,"isSidechain":true,"agentId":"sub1","type":"user","uuid":"c1","message":{"role":"user","content":"Explore the layout"}}' \
    '{"parentUuid":"c1","isSidechain":true,"agentId":"sub1","type":"assistant","uuid":"c2","message":{"role":"assistant","content":[{"type":"text","text":"Found two folders."}]}}' > "$session/subagents/agent-sub1.jsonl"
  printf '%s' '{"toolUseId":"toolu_sub","agentType":"Explore","finished":false}' > "$session/subagents/agent-sub1.meta.json"
}
subagent_ended() { printf '%s' '{"toolUseId":"toolu_sub","agentType":"Explore","finished":true}' > "$session/subagents/agent-sub1.meta.json"; }
# A dynamic workflow: its progress file and journal live next to the session, outside the conversation. A `hold` one carries
# the task id of its launch and runs until the Agent view's stop request makes the agent call `TaskStop` on it.
workflow() {
  # A held run is timed now: a launch hours old is shown as not confirmed and offers no Stop.
  local task='' stamp=''
  [[ $1 == *hold* ]] && task=' Task ID: wfix1' stamp=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
  record assistant '{"id":"msg_flow","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_flow","name":"Workflow","input":{"script":"export const meta = { name: '"'"'review-flow'"'"' }"}}]}'
  record user "{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"toolu_flow\",\"content\":[{\"type\":\"text\",\"text\":\"Workflow started. Progress: $session/workflows/wf_fix1.json$task\"}],\"is_error\":false}]}"
  mkdir -p "$session/workflows" "$session/subagents/workflows/wf_fix1"
  printf '%s' '{"workflowName":"review-flow","status":"running","phases":[{"title":"Plan"}],"workflowProgress":[{"type":"workflow_agent","agentId":"wa1","label":"Planner","state":"progress","phaseTitle":"Plan","tokens":1200,"toolCalls":3}]}' > "$session/workflows/wf_fix1.json"
  printf '%s\n' '{"type":"launched"}' '{"type":"started","agentId":"wa1","label":"Planner","phase":"Plan"}' > "$session/subagents/workflows/wf_fix1/journal.jsonl"
}
workflow_ended() {
  printf '%s' '{"workflowName":"review-flow","status":"completed","phases":[{"title":"Plan"}],"workflowProgress":[{"type":"workflow_agent","agentId":"wa1","label":"Planner","state":"done","phaseTitle":"Plan","tokens":2400,"toolCalls":5}]}' > "$session/workflows/wf_fix1.json"
  printf '%s\n' '{"type":"result","agentId":"wa1"}' >> "$session/subagents/workflows/wf_fix1/journal.jsonl"
}
# The agent's own `TaskStop` of the workflow: the call, its result and the summary Claude Code writes with status `killed`.
workflow_stopped() {
  record assistant '{"id":"msg_stop","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_stop","name":"TaskStop","input":{"task_id":"wfix1"}}]}'
  record user '{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_stop","content":[{"type":"text","text":"{\"message\":\"Successfully stopped task: wfix1\",\"task_id\":\"wfix1\",\"task_type\":\"local_workflow\"}"}],"is_error":false}]}'
  printf '%s' '{"workflowName":"review-flow","status":"killed","phases":[{"title":"Plan"}],"workflowProgress":[{"type":"workflow_agent","agentId":"wa1","label":"Planner","state":"progress","phaseTitle":"Plan","tokens":1200,"toolCalls":3}]}' > "$session/workflows/wf_fix1.json"
}
# One turn that edits a file next to the conversation and runs a command on it, recorded as Claude Code records them: a todo
# list, then an `Edit` and a `Bash` call with their results. The recorded exit code and output are the command's own.
change_notes() {
  local file=${transcript%/*}/notes.txt output code
  record assistant '{"id":"msg_todo","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_todo","name":"TodoWrite","input":{"todos":[{"content":"Edit the notes","status":"completed","activeForm":"Editing the notes"},{"content":"Check the notes","status":"in_progress","activeForm":"Checking the notes"},{"content":"Report back","status":"pending","activeForm":"Reporting back"}]}}]}'
  printf 'alpha\ngamma\ndelta\n' > "$file"
  record assistant "{\"id\":\"msg_edit\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"fixture-model\",\"content\":[{\"type\":\"tool_use\",\"id\":\"toolu_edit\",\"name\":\"Edit\",\"input\":{\"file_path\":\"$(escape "$file")\",\"old_string\":\"beta\",\"new_string\":\"gamma\\ndelta\"}}]}"
  record user '{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_edit","content":"The file has been updated."}]}'
  output=$(grep -c beta "$file"); code=$?
  record assistant '{"id":"msg_run","type":"message","role":"assistant","model":"fixture-model","content":[{"type":"tool_use","id":"toolu_run","name":"Bash","input":{"command":"grep -c beta notes.txt"}}]}'
  record user "{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"toolu_run\",\"content\":\"$(escape "Exit code $code"$'\n'"$output")\",\"is_error\":true}]}"
}
# The PermissionRequest hook Claude Code runs before a tool: it blocks until someone decides, and prints the decision.
permission() {
  local request='{"hook_event_name":"PermissionRequest","session_id":"5f0c1d2e-0000-4000-8000-0000000000aa","cwd":"/work/fixture","tool_name":"Bash","tool_input":{"command":"git push --force-with-lease"}}'
  LAZYSH_STATE_DIR=$state "$companion" approval-request --agent claude --timeout-seconds 60 <<<"$request"
}
# The hook Claude Code runs on a lifecycle event (`lazysh-agent claude-config --reported-history`): it names the session, its
# transcript and, through TMUX_PANE, this pane.
hook() {
  if [[ $report == opencode ]]; then
    # OpenCode reports only its status: busy while a turn runs, idle before the first and after each.
    local status=idle; [[ $1 == UserPromptSubmit ]] && status=busy
    [[ $1 == SessionStart || $1 == UserPromptSubmit || $1 == Stop ]] || return 0
    printf '{"type":"session.status","directory":"/work/fixture","properties":{"sessionID":"%s","status":{"type":"%s"}}}' "$opencode_session" "$status" |
      LAZYSH_STATE_DIR=$state "$companion" ingest --agent opencode
    note "OPENCODE_REPORT_EXIT $1 $?"
    return
  fi
  if [[ $report == gemini || $report == grok ]]; then
    local event=$1
    # Neither agent's hook set has a session start: the first prompt's report is what names the session file.
    [[ $1 == UserPromptSubmit || $1 == Stop ]] || return 0
    if [[ $report == gemini ]]; then [[ $1 == Stop ]] && event=AfterAgent || event=BeforeAgent; fi
    local camel=''
    # Grok Build sends both spellings; only it sends `hookEventName`.
    [[ $report == grok ]] && camel=",\"hookEventName\":\"$event\",\"transcriptPath\":\"$transcript\""
    printf '{"hook_event_name":"%s","session_id":"%s","transcript_path":"%s","cwd":"/work/fixture"%s%s}' "$event" "$fixed_session" "$transcript" "$camel" "$2" |
      LAZYSH_STATE_DIR=$state "$companion" ingest --agent "$report" --reported-history
    note "${report^^}_REPORT_EXIT $1 $?"
    return
  fi
  [[ $report == report ]] || return 0
  printf '{"hook_event_name":"%s","session_id":"5f0c1d2e-0000-4000-8000-0000000000aa","transcript_path":"%s","cwd":"/work/fixture"%s}' "$1" "$transcript" "$2" |
    LAZYSH_STATE_DIR=$state "$companion" ingest --agent claude --reported-history
  local result=$?
  note "CLAUDE_REPORT_EXIT $1 $result"
  return "$result"
}
# A TUI shows what was submitted; this one does so only when it reports, so the other cases keep their pane unchanged.
shown() { [[ -z $report ]] || printf '\r\n> %s\r\n' "${1//$'\n'/$'\r\n'}"; }
draw() { printf '\033[2J\033[H> \r\n\r\n  ⏸ %s · ? for shortcuts' "${modes[$mode]}"; }
# The mode line is also where Claude Code shows `esc to interrupt` while a turn runs, which is what a multiplexer that reads the
# screen (Herdr) takes for a working agent.
hint() {
  if [[ -n $report ]]; then
    # The prompt may occupy the old status row after tmux resizes a short pane.
    printf '\r\n  ⏸ %s · %s\r\n' "${modes[$mode]}" "$1"
  else
    printf '\x1b7\033[3;1H\033[2K  ⏸ %s · %s\x1b8' "${modes[$mode]}" "$1";
  fi
}

# A Claude Code `queue-operation` record: `enqueue` when a prompt is typed while a turn runs, `dequeue` when the agent takes it.
queue_op() {
  printf '{"type":"queue-operation","operation":"%s","timestamp":"%s","sessionId":"5f0c1d2e-0000-4000-8000-0000000000aa","content":"%s"}\n' \
    "$1" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$(escape "$2")" >> "$transcript"
}
queue_prompt() {
  note "QUEUED $(escape "$buf")"
  queue_op enqueue "$buf"
  queued+=("$buf")
  printf '\r\n  queued: %s\r\n' "${buf//$'\n'/$'\r\n'}"
}
# The held turn ended: the agent takes the oldest queued prompt as its next turn.
take_queued() {
  ((${#queued[@]})) || return 0
  buf=${queued[0]}; queued=("${queued[@]:1}")
  queue_op dequeue "$buf"
  submit
  buf=
}
# After a `box` prompt the pane draws Claude Code's ruled input box around what is typed: Ctrl+E and Ctrl+U edit it as there, so the Agent view can read and write it.
# As Claude Code, the rules span the pane and the caret is an inverse cell under a hidden terminal cursor, which the Agent view's guarded Send requires.
# The caret goes back to the saved position after the draft: a counted column would land inside a wide character.
input_box() {
  local rule width
  width=$(stty size); width=${width#* }
  printf -v rule '%*s' "$width" ''
  rule=${rule// /─}
  printf '\033[?25l\033[2J\033[H\r\n%s\r\n❯ %s\0337\r\n%s\r\n  ⏸ %s · ? for shortcuts' "$rule" "${buf//$'\n'/$'\r\n  '}" "$rule" "${modes[$mode]}"
  printf '\0338\033[7m \033[0m\b'
}
# Redrawn on a resize, as Claude Code does: rules left from a wider pane wrap into a box nobody can read.
trap '((boxed)) && input_box' WINCH
submit() {
  # Android can witness held work and then let the next composer prompt finish it, without host-side UI timing.
  if ((next_due)); then next_due=0; due=1; fi
  if ((next_sub_due)); then next_sub_due=0; sub_due=1; fi
  if ((held)); then held=0; note HOLD_ENDED; text 'Finished the held work.'; hint '? for shortcuts'; hook Stop ''; fi
  note "SUBMIT $(escape "$buf")"
  user "$buf"
  shown "$buf"
  hook UserPromptSubmit ",\"prompt\":\"$(escape "$buf")\""
  case $buf in
    hold*) note HOLD; held=1; queueing=0; [[ $buf == *queue* ]] && queueing=1; hint 'esc to interrupt' ;;
    ask*) asking=1; note ASKING; ask; question_dialog; hook Notification ",\"notification_type\":\"elicitation_dialog\"" ;;
    permission*) note PERMISSION_ASKED
      case $(permission) in
        *'"behavior":"allow"'*) note 'PERMISSION allow'; text 'Ran the command.' ;;
        *) note 'PERMISSION deny'; text 'Not allowed.' ;;
      esac
      hook Stop '' ;;
    subagent*) note SUBAGENT; subagent; sub_due=$((${EPOCHREALTIME/./} / 1000 + 1500)); [[ $buf == *hold* ]] && sub_due=$((1 << 62)); [[ $buf == *"until next"* ]] && { sub_due=$((1 << 62)); next_sub_due=1; } ;;
    workflow*) note WORKFLOW; workflow "$buf"; [[ $buf == *hold* ]] || flow_due=$((${EPOCHREALTIME/./} / 1000 + 1500)) ;;
    'Stop background task wfix1 '*) note WORKFLOW_STOPPED; workflow_stopped; text 'stopped'; hook Stop '' ;;
    background*) note BACKGROUND; background; due=$((${EPOCHREALTIME/./} / 1000 + 1000)); [[ $buf == *hold* ]] && due=$((1 << 62)); [[ $buf == *"until next"* ]] && { due=$((1 << 62)); next_due=1; } ;;
    'change notes') note CHANGED_NOTES; change_notes; text 'Changed the notes.'; hook Stop '' ;;
    box) boxed=1; text 'Answered: box'; hook Stop '' ;;
    'model list') picking=1; model_dialog; hook Stop '' ;;
    *) tool; text "Answered: ${buf:0:40}"; hook Stop '' ;;
  esac
}

if [[ $report == opencode ]]; then
  mkdir -p "${transcript%/*}"
  sqlite3 "$transcript" "PRAGMA journal_mode=WAL; CREATE TABLE session_v2(id TEXT PRIMARY KEY,title TEXT,revert TEXT,directory TEXT,time_updated INTEGER); CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,data TEXT,time_created INTEGER); CREATE TABLE session_inbox(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,delivery TEXT); INSERT INTO session_v2 VALUES('$opencode_session','Fixture work',NULL,'/work/fixture',$(now_ms));" > /dev/null
  note "OPENCODE_DATABASE_EXIT $?"
elif [[ $report == gemini || $report == grok ]]; then
  mkdir -p "${transcript%/*}"
  : > "$transcript"
  [[ $report == gemini ]] && printf '{"sessionId":"%s","projectHash":"p","startTime":"2026-11-04T10:00:00.000Z","lastUpdated":"2026-11-04T10:00:00.000Z"}\n' "$fixed_session" > "$transcript"
fi
stty raw -echo
printf '\033[?2004h'
draw
hook SessionStart ''
note READY
while true; do
  if [[ -n $pending ]]; then key=$pending; pending=''; status=0
  else IFS= read -rsn1 -d '' -t 0.2 key; status=$?; fi
  if ((status > 128)) && [[ -n $key ]]; then
    # Bash has already consumed these bytes. Feed them to the parser once.
    if [[ -n $report ]]; then
      if [[ $key == $'\e' ]]; then note 'READ_TIMEOUT escape'; else note 'READ_TIMEOUT other'; fi
    fi
    status=0
  fi
  if ((status > 128)); then
    # No key: the background command the agent started finishes on its own a moment later, or, for a `hold` prompt, when a test writes `$log.end`.
    now=$((${EPOCHREALTIME/./} / 1000))
    if [[ -e $log.end ]]; then rm -f "$log.end"; ((due)) && due=1; ((sub_due)) && sub_due=1; fi
    if ((due && now >= due)); then due=0; note BACKGROUND_ENDED; ended; fi
    if ((sub_due && now >= sub_due)); then sub_due=0; note SUBAGENT_ENDED; subagent_ended; fi
    if ((flow_due && now >= flow_due)); then flow_due=0; note WORKFLOW_ENDED; workflow_ended; fi
    if ((held)) && [[ -e $log.release ]]; then held=0; note HOLD_ENDED; text 'Finished the held work.'; hint '? for shortcuts'; hook Stop ''; take_queued; fi
    continue
  fi
  ((status == 0)) || break
  [[ -z $report ]] || printf '%d\n' "'$key" >> "$log.keys"
  if [[ $key == $'\e' ]]; then
    # A paste's `[200~` follows its Escape at once; a loaded runner can stall this process past 0.3 s, which read a paste as an Escape and text.
    next=
    IFS= read -rsn1 -d '' -t 1 next
    if [[ $next != '[' ]]; then
      # OpenCode arms an interrupt on the first Escape and requires a second one (its real 2.2.7 key profile).
      if [[ $report == opencode ]] && ((held)); then
        if [[ $next != $'\e' ]]; then pending=$next; hint 'esc again to interrupt'; continue; fi
        printf '%d\n' "'$next" >> "$log.keys"
        next=''
      fi
      note INTERRUPT; asking=0; text 'Interrupted by the user.'
      if ((held)); then held=0; hint '? for shortcuts'; printf '\r\nInterrupted by the user.\r\n'; hook Stop ''; fi
      pending=$next; continue
    fi
    csi=
    while IFS= read -rsn1 -d '' -t 1 c; do csi+=$c; [[ $c == [@-~] ]] && break; done
    case $csi in
      Z) mode=$(((mode + 1) % 3)); note "MODE ${modes[$mode]}"; draw ;;
      A) ((picking)) && move_choice -1 ;;
      B) ((picking)) && move_choice 1 ;;
      200~) pasting=1 ;;
      201~) pasting=0; ((boxed)) && input_box ;;
    esac
    continue
  fi
  if ((pasting)); then buf+=${key//$'\r'/$'\n'}; continue; fi
  # Enter reaches a bash read as CR or LF depending on the tty settings in force, so either byte submits.
  if [[ $key == $'\r' || $key == $'\n' ]]; then
    if ((picking)); then picking=0; note "PICKED $choice"; draw; text "Took row $choice of the model list."; continue; fi
    if ((held && queueing)); then queue_prompt; else submit; fi
    buf=
    ((boxed)) && input_box
    continue
  fi
  if ((asking)) && [[ $key == [12] ]]; then
    note "ANSWER $key"; asking=0; draw
    labels=(Flat Nested); answered "${labels[key - 1]}"; text "Chose ${labels[key - 1]}."; hook Stop ''
    continue
  fi
  if ((boxed)) && [[ $key == $'\x05' ]]; then continue; fi
  if ((boxed)) && [[ $key == $'\x15' ]]; then
    # The last line goes, or the break before it when the line is already empty.
    if [[ $buf == *$'\n' ]]; then buf=${buf%$'\n'}; elif [[ $buf == *$'\n'* ]]; then buf=${buf%$'\n'*}$'\n'; else buf=; fi
  else buf+=$key; fi
  ((boxed)) && input_box
done
