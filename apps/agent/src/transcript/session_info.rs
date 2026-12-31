//! The `session` object of a conversation page: model, mode, context, cost and where the agent
//! works (folder name, git branch, worktree name) as recorded.
//!
//! Absent means unknown, never zero. Only bounded scalars are copied; no prompt text, full paths
//! or credentials. Claude Code records the model and usage on assistant records, `permission-mode`,
//! `cost-state` and `worktree-state` records, and the folder and branch on every record; Codex
//! records `session_meta`, `turn_context` and `token_count` events.
use serde_json::{json, Map, Value};
use std::{io::Read, path::Path};

const MAX_LABEL: usize = 64;
const MAX_NAME: usize = 128;

/// A short identifier such as `claude-opus-5-5`, `plan` or `danger-full-access`.
const MAX_SUMMARY_BYTES: u64 = 1024 * 1024;

pub(super) fn label(value: &Value) -> Option<&str> {
    value.as_str().and_then(label_text)
}

fn label_text(text: &str) -> Option<&str> {
    (!text.is_empty()
        && text.len() <= MAX_LABEL
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.:/ ".contains(c)))
    .then_some(text)
}

/// The model of a non-synthetic assistant record.
fn reply_model(record: &Value) -> Option<&str> {
    label(&record["message"]["model"]).filter(|model| !model.starts_with('<'))
}

/// What `/model` and `/effort` printed into the transcript as `<local-command-stdout>`: the model
/// (as the agent names it, e.g. `Opus 5.5`) and the effort of a change made in the TUI, which no
/// assistant record shows until the next reply. A `Kept model` or any other output reports nothing.
fn command_change(record: &Value) -> Option<(Option<&str>, Option<&str>)> {
    let body = record["message"]["content"]
        .as_str()?
        .strip_prefix("<local-command-stdout>")?
        .split('<')
        .next()?;
    if let Some(rest) = body.strip_prefix("Set model to ") {
        let (name, tail) = match rest.strip_prefix('`') {
            Some(quoted) => quoted.split_once('`')?,
            None => rest
                .split_once(" and saved")
                .or_else(|| rest.split_once(" for this session"))
                .unwrap_or((rest, "")),
        };
        let effort = tail
            .split_once(" with `")
            .and_then(|(_, after)| after.split_once("` effort"))
            .and_then(|(level, _)| label_text(level));
        return Some((label_text(name), effort));
    }
    let level = body.strip_prefix("Set effort level to ")?;
    Some((None, level.split([' ', ':']).next().and_then(label_text)))
}

/// A folder or branch name: printable text, bounded, since names are not limited to a safe alphabet.
pub(super) fn name(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| {
        !text.is_empty() && text.len() <= MAX_NAME && !text.chars().any(char::is_control)
    })
}

/// The last component of a path; the full path is not sent.
fn folder(path: &Value) -> Option<Value> {
    let last = path
        .as_str()?
        .rsplit(['/', '\\'])
        .find(|part| !part.is_empty())?;
    name(&json!(last)).map(|text| json!(text))
}

/// Grok Build writes no model in `updates.jsonl`; its `summary.json` holds the model and effort the session uses now and is
/// rewritten as soon as `/model` or `/effort` changes them (observed 1.0.116).
pub(crate) fn grok_summary(path: &Path) -> Option<(String, Option<String>)> {
    if !std::fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX_SUMMARY_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    let summary: Value = serde_json::from_slice(&bytes).ok()?;
    let model = label(&summary["current_model_id"])?.to_owned();
    Some((
        model,
        label(&summary["reasoning_effort"]).map(str::to_owned),
    ))
}

#[derive(Default)]
pub(super) struct Session(Map<String, Value>);

impl Session {
    fn set(&mut self, key: &str, value: Option<Value>) {
        match value {
            Some(value) => self.0.insert(key.into(), value),
            None => self.0.remove(key),
        };
    }

    /// What the session has loaded (MCP servers, skills, agents, instruction files), under `info`.
    pub(super) fn with_info(mut self, info: Option<Value>) -> Self {
        self.set("info", info);
        self
    }

    pub(super) fn into_value(self) -> Option<Value> {
        (!self.0.is_empty()).then_some(Value::Object(self.0))
    }

    /// The model of the newest assistant message that recorded one.
    pub(super) fn cline(&mut self, messages: &[Value]) {
        self.set(
            "model",
            messages
                .iter()
                .rev()
                .find_map(|message| label(&message["modelInfo"]["id"]))
                .map(|model| json!(model)),
        );
    }

    /// The model and the prompt size of the newest Gemini message that recorded them; the window is not recorded.
    pub(super) fn gemini(&mut self, messages: &[Value]) {
        let recorded = || {
            messages
                .iter()
                .rev()
                .filter(|message| message["type"] == "gemini")
        };
        self.set(
            "model",
            recorded()
                .find_map(|message| label(&message["model"]))
                .map(|model| json!(model)),
        );
        self.set(
            "usage",
            recorded()
                .find_map(|message| message["tokens"]["input"].as_u64())
                .map(|used| json!({"usedTokens": used})),
        );
    }

    /// `permission_mode` and the total cost come from file-level records; the rest from the
    /// active chain, newest first.
    pub(super) fn claude(
        newest_first: &[&Value],
        permission_mode: Option<&Value>,
        cost_usd: Option<f64>,
        worktree: Option<&Value>,
    ) -> Self {
        let mut session = Self::default();
        // `Some(None)` is a cleared goal, which ends the search.
        let goal = newest_first.iter().find_map(|record| {
            let attachment = &record["attachment"];
            if record["type"] != "attachment" || attachment["type"] != "goal_status" {
                return None;
            }
            let objective = attachment["condition"]
                .as_str()
                .filter(|text| !text.trim().is_empty() && text.len() <= 16_384)?;
            let met = attachment["met"].as_bool()?;
            // `sentinel` marks the command itself: unmet it sets the goal, met it is `/goal clear`.
            if met && attachment["sentinel"] == true {
                return Some(None);
            }
            let mut goal =
                json!({"objective": objective, "status": if met {"complete"} else {"active"}});
            if let Some(timestamp) = record["timestamp"].as_str().filter(|text| text.len() <= 64) {
                goal["updatedAt"] = json!(timestamp);
            }
            Some(Some(goal))
        });
        session.set("goal", goal.flatten());
        let assistants = newest_first
            .iter()
            .filter(|record| record["type"] == "assistant");
        // A change made in the TUI is recorded by its command output before the next reply does.
        session.set(
            "model",
            newest_first
                .iter()
                .find_map(|record| match record["type"].as_str() {
                    Some("assistant") => reply_model(record),
                    Some("user") => command_change(record).and_then(|(model, _)| model),
                    _ => None,
                })
                .map(|model| json!(model)),
        );
        // The newest reply states its effort (absent when its model has none); a newer command may too.
        session.set(
            "effort",
            newest_first
                .iter()
                .find_map(|record| match record["type"].as_str() {
                    Some("assistant") => reply_model(record).map(|_| label(&record["effort"])),
                    Some("user") => command_change(record)
                        .and_then(|(_, effort)| effort)
                        .map(Some),
                    _ => None,
                })
                .flatten()
                .map(|effort| json!(effort)),
        );
        session.set(
            "usage",
            assistants.clone().find_map(|record| {
                let usage = &record["message"]["usage"];
                let total = [
                    "input_tokens",
                    "cache_read_input_tokens",
                    "cache_creation_input_tokens",
                    "output_tokens",
                ]
                .iter()
                .map(|key| usage[*key].as_u64())
                .try_fold(0u64, |sum, count| {
                    count.map(|count| sum.saturating_add(count))
                })?;
                Some(json!({"usedTokens":total}))
            }),
        );
        session.set("mode", permission_mode.and_then(label).map(|m| json!(m)));
        session.set(
            "folder",
            newest_first
                .iter()
                .find_map(|record| folder(&record["cwd"])),
        );
        session.set(
            "branch",
            newest_first
                .iter()
                .find_map(|record| name(&record["gitBranch"]))
                .map(|branch| json!(branch)),
        );
        session.set("worktree", worktree.and_then(name).map(|text| json!(text)));
        session.set(
            "cost",
            cost_usd
                .filter(|usd| usd.is_finite() && *usd >= 0.0)
                .map(|usd| json!({"usd":usd})),
        );
        session
    }

    /// OpenCode records the model, agent, cost and token counts on each assistant message (V2 `model.id`, V1 `modelID`),
    /// and the folder as the session's directory (V2) or the message's `path.cwd` (V1). `newest_first` are assistant messages.
    pub(super) fn opencode(
        newest_first: &[&Value],
        directory: Option<&str>,
        goal: Option<Value>,
    ) -> Self {
        let mut session = Self::default();
        session.set("goal", goal);
        // The effort is the variant the same newest reply ran with; an older reply's variant is not this model's.
        let newest = newest_first.iter().find_map(|data| {
            label(&data["model"]["id"])
                .or_else(|| label(&data["modelID"]))
                // OpenCode 2.6 writes `default` for a reply that ran without a variant.
                .map(|model| {
                    let variant = label(&data["model"]["variant"]);
                    (model, variant.filter(|variant| *variant != "default"))
                })
        });
        session.set("model", newest.as_ref().map(|(model, _)| json!(model)));
        session.set(
            "effort",
            newest
                .and_then(|(_, effort)| effort)
                .map(|effort| json!(effort)),
        );
        session.set(
            "mode",
            newest_first
                .iter()
                .find_map(|data| label(&data["agent"]).or_else(|| label(&data["mode"])))
                .map(|mode| json!(mode)),
        );
        // What the footer counts as the context in use: everything the last reply read and wrote.
        session.set(
            "usage",
            newest_first.iter().find_map(|data| {
                let tokens = &data["tokens"];
                let total = [
                    &tokens["input"],
                    &tokens["output"],
                    &tokens["reasoning"],
                    &tokens["cache"]["read"],
                    &tokens["cache"]["write"],
                ]
                .iter()
                .try_fold(0u64, |sum, count| {
                    count.as_u64().map(|count| sum.saturating_add(count))
                })?;
                // A reply still streaming has recorded no tokens yet.
                (total > 0).then(|| json!({"usedTokens":total}))
            }),
        );
        let costs: Vec<f64> = newest_first
            .iter()
            .filter_map(|data| data["cost"].as_f64())
            .collect();
        let usd: f64 = costs.iter().sum();
        session.set(
            "cost",
            (!costs.is_empty() && usd.is_finite() && usd >= 0.0).then(|| json!({"usd":usd})),
        );
        let named = directory.and_then(|path| folder(&json!(path)));
        session.set(
            "folder",
            named.or_else(|| {
                newest_first
                    .iter()
                    .find_map(|data| folder(&data["path"]["cwd"]))
            }),
        );
        session
    }

    /// The reasoning effort of a Codex record: the one it names itself (Codex 0.174), else the one inside its
    /// collaboration mode (older versions).
    fn set_effort(&mut self, collaboration: &Value, effort: &Value) {
        let effort =
            label(effort).or_else(|| label(&collaboration["settings"]["reasoning_effort"]));
        self.set("effort", effort.map(|m| json!(m)));
    }

    /// The mode, approval policy and sandbox a settings change names, a turn before `turn_context` does (Shift+Tab,
    /// `/permissions`). A record that names none of them keeps what the last turn said.
    fn codex_permissions(&mut self, settings: &Value) {
        if let Some(mode) = label(&settings["collaboration_mode"]["mode"]) {
            self.set("mode", Some(json!(mode)));
        }
        let Some(approval) = label(&settings["approval_policy"]) else {
            return;
        };
        self.set("approval", Some(json!(approval)));
        let sandbox = match label(&settings["active_permission_profile"]["id"]) {
            Some(":workspace") => Some("workspace-write"),
            Some(":read-only") => Some("read-only"),
            Some(":danger-full-access") => Some("danger-full-access"),
            profile => profile.or_else(|| label(&settings["sandbox_policy"]["type"])),
        };
        self.set("sandbox", sandbox.map(|m| json!(m)));
    }

    /// Feed every rollout record in order; later records replace earlier values.
    pub(super) fn codex(&mut self, record: &Value) {
        let payload = &record["payload"];
        match record["type"].as_str() {
            Some("session_meta") => {
                self.set("folder", folder(&payload["cwd"]));
                self.set("branch", name(&payload["git"]["branch"]).map(|b| json!(b)));
            }
            Some("turn_context") => {
                self.set(
                    "folder",
                    folder(&payload["cwd"]).or_else(|| self.0.get("folder").cloned()),
                );
                self.set("model", label(&payload["model"]).map(|m| json!(m)));
                let mode = &payload["collaboration_mode"];
                let turn_mode = label(&mode["mode"]).map(|m| json!(m));
                // A default turn may name no mode (Codex 0.180): only a `default` the settings record named stays.
                if turn_mode.is_some() || self.0.get("mode") != Some(&json!("default")) {
                    self.set("mode", turn_mode);
                }
                self.set_effort(mode, &payload["effort"]);
                self.set(
                    "approval",
                    label(&payload["approval_policy"]).map(|m| json!(m)),
                );
                let sandbox = label(&payload["sandbox_policy"]["type"])
                    .or_else(|| label(&payload["permission_profile"]["type"]));
                self.set("sandbox", sandbox.map(|m| json!(m)));
            }
            // Codex 0.174 records every change of `/model` or the reasoning level here at once, a turn before `turn_context`.
            Some("event_msg") if payload["type"] == "thread_settings_applied" => {
                let settings = &payload["thread_settings"];
                self.set("model", label(&settings["model"]).map(|m| json!(m)));
                self.set_effort(
                    &settings["collaboration_mode"],
                    &settings["reasoning_effort"],
                );
                self.codex_permissions(settings);
            }
            Some("event_msg") if payload["type"] == "thread_goal_updated" => {
                let goal = &payload["goal"];
                let objective = goal["objective"]
                    .as_str()
                    .filter(|text| !text.trim().is_empty() && text.len() <= 16_384);
                let status = label(&goal["status"]);
                if let (Some(objective), Some(status)) = (objective, status) {
                    let mut value = json!({"objective":objective,"status":status});
                    for (source, target) in [
                        ("tokensUsed", "tokensUsed"),
                        ("tokenBudget", "tokenBudget"),
                        ("timeUsedSeconds", "timeUsedSeconds"),
                    ] {
                        if let Some(number) = goal[source].as_u64() {
                            value[target] = json!(number);
                        }
                    }
                    if let Some(timestamp) =
                        record["timestamp"].as_str().filter(|text| text.len() <= 64)
                    {
                        value["updatedAt"] = json!(timestamp);
                    }
                    self.set("goal", Some(value));
                } else if goal.is_null() {
                    self.set("goal", None);
                }
            }
            Some("event_msg") if payload["type"] == "thread_goal_cleared" => self.set("goal", None),
            Some("event_msg") if payload["type"] == "token_count" => {
                let info = &payload["info"];
                let used = info["last_token_usage"]["total_tokens"].as_u64();
                self.set(
                    "usage",
                    used.map(|used| {
                        let mut usage = json!({"usedTokens":used});
                        if let Some(limit) = info["model_context_window"].as_u64() {
                            usage["limitTokens"] = json!(limit);
                        }
                        usage
                    }),
                );
                let limits: Vec<Value> = ["primary", "secondary"]
                    .iter()
                    .filter_map(|kind| {
                        let window = &payload["rate_limits"][*kind];
                        let percent = window["used_percent"]
                            .as_f64()
                            .filter(|p| p.is_finite() && (0.0..=100.0).contains(p))?;
                        Some(json!({
                            "kind":kind,"usedPercent":percent,
                            "windowMinutes":window["window_minutes"].as_u64(),
                            "resetsAt":window["resets_at"].as_u64(),
                        }))
                    })
                    .collect();
                self.set("rateLimits", (!limits.is_empty()).then(|| json!(limits)));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_session_reports_what_is_recorded_and_omits_the_rest() {
        let synthetic = json!({"type":"assistant","message":{"model":"<synthetic>"}});
        let assistant = json!({"type":"assistant","message":{"model":"claude-opus-5-5","usage":{
            "input_tokens":2,"cache_read_input_tokens":100,"cache_creation_input_tokens":30,"output_tokens":8}}});
        let user = json!({"type":"user"});
        let session = Session::claude(
            &[&user, &synthetic, &assistant],
            Some(&json!("plan")),
            Some(3.5),
            None,
        )
        .into_value()
        .unwrap();
        assert_eq!(
            session,
            json!({"model":"claude-opus-5-5","usage":{"usedTokens":140},"mode":"plan","cost":{"usd":3.5}})
        );
        assert!(Session::claude(&[&user], None, None, None)
            .into_value()
            .is_none());
        // Unknown stays absent; a malformed label is not displayed.
        let odd = json!({"type":"assistant","message":{"model":"x\u{1b}[31m"}});
        assert!(
            Session::claude(&[&odd], Some(&json!("a".repeat(65))), None, None)
                .into_value()
                .is_none()
        );
    }

    /// Records as Claude Code 2.1.326 writes them: `effort` on each reply, and the output of
    /// `/model` and `/effort` as a user record (observed on a real session).
    fn reply(model: &str, effort: Option<&str>) -> Value {
        let mut record = json!({"type":"assistant","message":{"model":model}});
        if let Some(effort) = effort {
            record["effort"] = json!(effort);
        }
        record
    }

    fn command(output: &str) -> Value {
        json!({"type":"user","message":{"role":"user","content":format!("<local-command-stdout>{output}</local-command-stdout>")}})
    }

    fn model_effort(oldest_first: &[Value]) -> (Option<Value>, Option<Value>) {
        let newest: Vec<&Value> = oldest_first.iter().rev().collect();
        let session = Session::claude(&newest, None, None, None).into_value();
        let field = |key: &str| session.as_ref().and_then(|s| s.get(key).cloned());
        (field("model"), field("effort"))
    }

    #[test]
    fn claude_model_and_effort_follow_the_last_reply_and_the_last_change_in_the_tui() {
        let first = reply("claude-opus-5-5", Some("high"));
        assert_eq!(
            model_effort(std::slice::from_ref(&first)),
            (Some(json!("claude-opus-5-5")), Some(json!("high")))
        );
        // `/effort` and `/model` before the next reply: the command output is the only record.
        let set_effort = command("Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning than high, just below maximum (on supported models)");
        assert_eq!(
            model_effort(&[first.clone(), set_effort.clone()]),
            (Some(json!("claude-opus-5-5")), Some(json!("xhigh")))
        );
        let set_model = command("Set model to `Fable 5.2` for this session only");
        assert_eq!(
            model_effort(&[first.clone(), set_effort.clone(), set_model.clone()]),
            (Some(json!("Fable 5.2")), Some(json!("xhigh")))
        );
        let both = command("Set model to `Sonnet 5.5` and saved as your default for new sessions with `medium` effort");
        assert_eq!(
            model_effort(&[first.clone(), both.clone()]),
            (Some(json!("Sonnet 5.5")), Some(json!("medium")))
        );
        // The next reply states both again and wins over the command output.
        let next = reply("claude-sonnet-5-5", Some("medium"));
        assert_eq!(
            model_effort(&[first.clone(), both, next]),
            (Some(json!("claude-sonnet-5-5")), Some(json!("medium")))
        );
        // A reply from a model without effort does not inherit the effort of an older one.
        assert_eq!(
            model_effort(&[first.clone(), reply("claude-haiku-5-5", None)]),
            (Some(json!("claude-haiku-5-5")), None)
        );
        // Output that changes nothing, and the unquoted alias form, are handled.
        let kept = command("Kept model as `Opus 5.5`");
        assert_eq!(
            model_effort(&[first.clone(), set_model, kept]),
            (Some(json!("Fable 5.2")), Some(json!("high")))
        );
        assert_eq!(
            model_effort(&[command("Set model to Sonnet")]),
            (Some(json!("Sonnet")), None)
        );
    }

    #[test]
    fn claude_without_a_model_or_effort_reports_neither_and_drops_unsafe_values() {
        let user = json!({"type":"user","message":{"content":"hello"}});
        assert_eq!(model_effort(&[user]), (None, None));
        // A synthetic reply, a control character, an oversized value and an unrelated command output.
        let synthetic = reply("<synthetic>", Some("high"));
        let escape = reply("claude-opus-5-5", Some("x\u{1b}[31m"));
        let long = command(&format!("Set effort level to {}", "e".repeat(65)));
        let other = command("Auto-compact window for Sonnet 5.5 unchanged: 1m tokens");
        assert_eq!(model_effort(&[synthetic, long, other]), (None, None));
        assert_eq!(
            model_effort(&[escape]),
            (Some(json!("claude-opus-5-5")), None)
        );
    }

    #[test]
    fn claude_reports_the_folder_name_branch_and_worktree_but_never_the_path() {
        let old = json!({"type":"user","cwd":"/home/me/old","gitBranch":"main"});
        let new = json!({"type":"assistant","cwd":"/home/me/dev/.worktrees/fix-login/","gitBranch":"fix/login"});
        let session = Session::claude(&[&new, &old], None, None, Some(&json!("fix-login")))
            .into_value()
            .unwrap();
        assert_eq!(
            session,
            json!({"folder":"fix-login","branch":"fix/login","worktree":"fix-login"})
        );
        // A control character, an empty name or an oversized one is dropped; the others stay.
        let odd = json!({"type":"user","cwd":"/","gitBranch":"x\u{1b}[31m"});
        let long = json!({"type":"user","cwd":"C:\\Users\\me\\proj","gitBranch":"b".repeat(129)});
        assert_eq!(
            Session::claude(&[&odd, &long], None, None, Some(&json!(""))).into_value(),
            Some(json!({"folder":"proj"}))
        );
    }

    #[test]
    fn codex_reports_the_folder_and_branch_of_the_session() {
        let mut session = Session::default();
        session.codex(&json!({"type":"session_meta","payload":{"cwd":"/work/app","git":{"branch":"main","commit_hash":"abc"}}}));
        assert_eq!(session.0["folder"], "app");
        assert_eq!(session.0["branch"], "main");
        session.codex(&json!({"type":"turn_context","payload":{"cwd":"/work/app/sub"}}));
        assert_eq!(session.0["folder"], "sub");
        assert_eq!(session.0["branch"], "main");
        session.codex(&json!({"type":"session_meta","payload":{"cwd":"/work/app"}}));
        assert!(session.0.get("branch").is_none());
    }

    #[test]
    fn codex_session_follows_the_latest_records_and_clears_unavailable_usage() {
        let mut session = Session::default();
        session.codex(&json!({"type":"turn_context","payload":{
            "model":"gpt-6.1-terra","approval_policy":"never","sandbox_policy":{"type":"danger-full-access"},
            "collaboration_mode":{"mode":"plan","settings":{"reasoning_effort":"medium"}}}}));
        session.codex(&json!({"type":"event_msg","payload":{"type":"token_count","info":{
            "last_token_usage":{"total_tokens":32248},"model_context_window":475000},
            "rate_limits":{"primary":{"used_percent":43.0,"window_minutes":10080,"resets_at":1793774148},"secondary":null}}}));
        assert_eq!(
            session.0["usage"],
            json!({"usedTokens":32248,"limitTokens":475000})
        );
        assert_eq!(session.0["mode"], "plan");
        assert_eq!(session.0["sandbox"], "danger-full-access");
        assert_eq!(session.0["rateLimits"][0]["usedPercent"], 43.0);
        session.codex(&json!({"type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":null}}));
        assert!(session.0.get("usage").is_none() && session.0.get("rateLimits").is_none());
        assert_eq!(session.0["model"], "gpt-6.1-terra");
    }

    #[test]
    fn codex_model_and_effort_follow_the_newest_of_a_turn_and_a_settings_change() {
        let mut session = Session::default();
        // Before 0.174 the effort sat inside the collaboration mode of the `turn_context`.
        session.codex(&json!({"type":"turn_context","payload":{"model":"gpt-6.1-terra","collaboration_mode":{"mode":"default","settings":{"reasoning_effort":"high"}}}}));
        assert_eq!(
            (&session.0["model"], &session.0["effort"]),
            (&json!("gpt-6.1-terra"), &json!("high"))
        );
        let applied = |model: Value, effort: Value| json!({"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":model,"reasoning_effort":effort}}});
        session.codex(&applied(json!("gpt-6.2-sol"), json!("low")));
        assert_eq!(
            (&session.0["model"], &session.0["effort"]),
            (&json!("gpt-6.2-sol"), &json!("low"))
        );
        // A model without reasoning levels, or a value that is no label, leaves nothing shown rather than the last one.
        session.codex(&applied(json!("x\u{1b}[31m"), Value::Null));
        assert!(session.0.get("model").is_none() && session.0.get("effort").is_none());
        // A settings record that names no mode keeps the turn's.
        assert_eq!(session.0["mode"], "default");
    }
}
