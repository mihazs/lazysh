//! Answers the approval or question a running Codex turn waits on, and interrupts that turn, through the
//! app-server daemon its terminal uses (#1611). Nothing is typed into the terminal: the daemon resolves
//! the request and the terminal closes its prompt.
//!
//! An answer names one listed request by its id and a hash of everything the daemon sent with it. The
//! request is replayed by the daemon to this connection right before the answer, so one that was already
//! answered, or that changed, is refused with nothing sent. A refusal prints
//! `{"accepted":false,"reason":...}` and exits successfully so a client can say why.
use crate::Result;
use clap::Subcommand;
use serde_json::{json, Value};

#[derive(Subcommand)]
// Windows has no daemon socket to speak to, so nothing there reads the arguments.
#[cfg_attr(not(unix), allow(dead_code))]
pub enum Command {
    /// Print the approvals and questions the running turn of one thread waits on.
    List {
        #[arg(long)]
        session_id: String,
    },
    /// Answer one listed request, once.
    Reply {
        #[arg(long)]
        session_id: String,
        #[arg(long)]
        id: i64,
        #[arg(long)]
        expected_hash: String,
        /// An approval: one of the request's own listed decisions.
        #[arg(long, conflicts_with = "answer", required_unless_present = "answer")]
        decision: Option<String>,
        /// A question: a JSON object of question id to answer.
        #[arg(long)]
        answer: Option<String>,
    },
    /// Interrupt the running turn, only while it is the one named.
    Interrupt {
        #[arg(long)]
        session_id: String,
        #[arg(long)]
        turn_id: String,
    },
}

#[cfg(not(unix))]
pub fn run(command: Command) -> Result<Value> {
    Ok(match command {
        Command::List { .. } => json!({"schemaVersion":1,"service":{"available":false}}),
        _ => json!({"schemaVersion":1,"accepted":false,"reason":"unavailable"}),
    })
}

#[cfg(unix)]
pub use daemon::run;

#[cfg(unix)]
mod daemon {
    use super::super::{codex_live, herdr_session, TranscriptAgent};
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{
        os::unix::net::UnixStream,
        time::{Duration, Instant},
    };

    const STEP: Duration = Duration::from_secs(2);
    /// The daemon replays what is pending at once; this much silence ends the list.
    const QUIET: Duration = Duration::from_millis(200);
    const MAX_REQUESTS: usize = 8;
    /// A decision is offered only when everything it decides fits in what is shown.
    const MAX_DETAIL: usize = 16 * 1024;
    const MAX_QUESTIONS: usize = 8;
    const MAX_OPTIONS: usize = 20;
    const MAX_ANSWER: usize = 4096;
    /// The decisions that decide this request alone or this session; the ones that write a lasting rule
    /// stay in the terminal.
    const DECISIONS: [&str; 4] = ["accept", "acceptForSession", "decline", "cancel"];
    /// What Codex's terminal sends for an answer typed in place of the listed choices.
    const OTHER: &str = "None of the above";
    const NOTE: &str = "user_note: ";

    struct Thread {
        stream: UnixStream,
        id: String,
        /// The newest turn as the daemon has it.
        turn: Value,
        flagged: bool,
    }

    fn open(session: &str) -> Option<Thread> {
        let rollout = herdr_session::locate(TranscriptAgent::Codex, session).ok()?;
        let (stream, resumed) = codex_live::open(&rollout, session).ok()?;
        let flagged = resumed["thread"]["status"]["activeFlags"]
            .as_array()
            .is_some_and(|flags| !flags.is_empty());
        Some(Thread {
            stream,
            id: session.to_owned(),
            turn: resumed["initialTurnsPage"]["data"][0].clone(),
            flagged,
        })
    }

    /// The requests the daemon replays to a connection that joins a waiting turn.
    fn pending(thread: &mut Thread) -> Vec<Value> {
        let mut requests = Vec::new();
        if !thread.flagged || thread.stream.set_read_timeout(Some(QUIET)).is_err() {
            return requests;
        }
        let started = Instant::now();
        while started.elapsed() < STEP && requests.len() < MAX_REQUESTS {
            match codex_live::receive(&mut thread.stream) {
                Ok(message) => {
                    if message["id"].is_i64()
                        && message["method"].is_string()
                        && message["params"]["threadId"] == *thread.id
                    {
                        requests.push(message);
                    }
                }
                Err(_) if requests.is_empty() => {}
                Err(_) => break,
            }
        }
        let _ = thread.stream.set_read_timeout(Some(STEP));
        requests
    }

    fn digest(request: &Value) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("{}{}", request["method"], request["params"]))
        )
    }

    /// What an approval would allow, in full, or `None` when it cannot be shown.
    fn detail(params: &Value, turn: &Value, files: bool) -> Option<String> {
        let mut lines = Vec::new();
        if files {
            let item = turn["items"]
                .as_array()?
                .iter()
                .find(|item| item["id"] == params["itemId"])?;
            for change in item["changes"].as_array()? {
                lines.push(format!(
                    "{} {}\n{}",
                    change["kind"]["type"].as_str()?,
                    change["path"].as_str()?,
                    change["diff"].as_str()?
                ));
            }
        } else {
            lines.push(params["command"].as_str()?.to_owned());
        }
        for key in [
            "cwd",
            "reason",
            "grantRoot",
            "networkApprovalContext",
            "additionalPermissions",
        ] {
            match &params[key] {
                Value::Null => {}
                Value::String(text) => lines.push(format!("{key}: {text}")),
                value => lines.push(format!("{key}: {value}")),
            }
        }
        Some(lines.join("\n")).filter(|text| !lines.is_empty() && text.len() <= MAX_DETAIL)
    }

    fn decisions(params: &Value) -> Vec<&'static str> {
        match params["availableDecisions"].as_array() {
            Some(listed) => DECISIONS
                .into_iter()
                .filter(|known| listed.iter().any(|one| one == known))
                .collect(),
            None => DECISIONS.to_vec(),
        }
    }

    /// The questions as the fields of a form, or `None` when one of them cannot be asked here.
    fn fields(params: &Value) -> Option<Vec<Value>> {
        let questions = params["questions"].as_array()?;
        if questions.is_empty() || questions.len() > MAX_QUESTIONS {
            return None;
        }
        questions
            .iter()
            .map(|question| {
                let options = question["options"].as_array().map_or(&[][..], Vec::as_slice);
                if question["isSecret"] == true || options.len() > MAX_OPTIONS {
                    return None;
                }
                let options: Vec<Value> = options
                    .iter()
                    .map(|option| {
                        let label = option["label"].as_str()?;
                        Some(json!({"value":label,"label":label,"description":option["description"]}))
                    })
                    .collect::<Option<_>>()?;
                Some(json!({"key":question["id"].as_str()?,"type":"string","required":true,
                    "title":question["header"].as_str()?,"description":question["question"].as_str()?,
                    "custom":question["isOther"] == true,"options":options}))
            })
            .collect::<Option<_>>()
            .filter(|fields: &Vec<Value>| json!(fields).to_string().len() <= MAX_DETAIL)
    }

    /// One request as a card; `None` for one only the terminal answers: another kind, or a request that
    /// cannot be shown whole.
    fn card(request: &Value, turn: &Value) -> Option<Value> {
        let params = &request["params"];
        let mut card = json!({"id":request["id"],"hash":digest(request)});
        match request["method"].as_str()? {
            method @ ("item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval") => {
                let files = method == "item/fileChange/requestApproval";
                card["kind"] = json!(if files { "files" } else { "command" });
                card["detail"] = json!(detail(params, turn, files)?);
                card["decisions"] = json!(decisions(params));
            }
            "item/tool/requestUserInput" => {
                card["kind"] = json!("question");
                card["fields"] = json!(fields(params)?);
            }
            _ => return None,
        }
        Some(card)
    }

    /// The daemon's answer shape for what the person chose, checked against the questions asked.
    fn answers(fields: &[Value], raw: &str) -> Option<Value> {
        let chosen: serde_json::Map<String, Value> = (raw.len() <= 4 * MAX_ANSWER)
            .then(|| serde_json::from_str(raw).ok())
            .flatten()?;
        if chosen.len() != fields.len() {
            return None;
        }
        let answers = fields
            .iter()
            .map(|field| {
                let key = field["key"].as_str()?;
                let text = chosen.get(key)?.as_str()?;
                if text.trim().is_empty() || text.len() > MAX_ANSWER {
                    return None;
                }
                let options = field["options"].as_array()?;
                let answer = if options.iter().any(|option| option["value"] == text) {
                    json!([text])
                } else if options.is_empty() {
                    json!([format!("{NOTE}{text}")])
                } else if field["custom"] == true {
                    json!([OTHER, format!("{NOTE}{text}")])
                } else {
                    return None;
                };
                Some((key.to_owned(), json!({"answers":answer})))
            })
            .collect::<Option<serde_json::Map<_, _>>>()?;
        Some(json!({"answers":answers}))
    }

    fn refused(reason: &str) -> Value {
        json!({"schemaVersion":1,"accepted":false,"reason":reason})
    }

    fn accepted() -> Value {
        json!({"schemaVersion":1,"accepted":true})
    }

    fn list(session: &str) -> Value {
        let Some(mut thread) = open(session) else {
            return json!({"schemaVersion":1,"service":{"available":false}});
        };
        let requests: Vec<Value> = pending(&mut thread)
            .iter()
            .filter_map(|request| card(request, &thread.turn))
            .collect();
        let turn = (thread.turn["status"] == "inProgress").then(|| &thread.turn["id"]);
        json!({"schemaVersion":1,"service":{"available":true},"turnId":turn,"requests":requests})
    }

    fn reply(
        session: &str,
        id: i64,
        hash: &str,
        decision: Option<&str>,
        answer: Option<&str>,
    ) -> Value {
        let Some(mut thread) = open(session) else {
            return refused("unavailable");
        };
        let Some(request) = pending(&mut thread)
            .into_iter()
            .find(|request| request["id"] == id)
        else {
            return refused("gone");
        };
        if digest(&request) != hash {
            return refused("changed");
        }
        let Some(card) = card(&request, &thread.turn) else {
            return refused("unsupported");
        };
        let result = match (decision, answer, card["fields"].as_array()) {
            (Some(decision), None, None)
                if card["decisions"]
                    .as_array()
                    .is_some_and(|listed| listed.iter().any(|one| one == decision)) =>
            {
                json!({"decision":decision})
            }
            (None, Some(answer), Some(fields)) => match answers(fields, answer) {
                Some(result) => result,
                None => return refused("invalid"),
            },
            _ => return refused("unsupported"),
        };
        if codex_live::send(&mut thread.stream, &json!({"id":id,"result":result})).is_err() {
            return refused("unavailable");
        }
        // shortcut: the first answer wins and the daemon does not say whose it was, so a tap in the
        // terminal within this same moment reads as this one; Codex has no conditional resolve.
        let started = Instant::now();
        while started.elapsed() < STEP {
            let Ok(message) = codex_live::receive(&mut thread.stream) else {
                break;
            };
            if message["method"] == "serverRequest/resolved"
                && message["params"]["threadId"] == *thread.id
                && message["params"]["requestId"] == id
            {
                return accepted();
            }
        }
        refused("unavailable")
    }

    fn interrupt(session: &str, turn: &str) -> Value {
        let Some(mut thread) = open(session) else {
            return refused("unavailable");
        };
        if thread.turn["status"] != "inProgress" || thread.turn["id"] != turn {
            return refused("idle");
        }
        let params = json!({"threadId":thread.id,"turnId":turn});
        match codex_live::call(&mut thread.stream, 4, "turn/interrupt", params) {
            Ok(_) => accepted(),
            Err(_) => refused("unavailable"),
        }
    }

    pub fn run(command: Command) -> Result<Value> {
        Ok(match command {
            Command::List { session_id } => list(&session_id),
            Command::Reply {
                session_id,
                id,
                expected_hash,
                decision,
                answer,
            } => reply(
                &session_id,
                id,
                &expected_hash,
                decision.as_deref(),
                answer.as_deref(),
            ),
            Command::Interrupt {
                session_id,
                turn_id,
            } => interrupt(&session_id, &turn_id),
        })
    }
}
