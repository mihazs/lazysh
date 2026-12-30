//! A bounded read of Zellij's first structured session event.
use crate::{Error, Result};
use serde_json::Value;
use std::{collections::HashSet, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::Command,
    time::timeout,
};

const MAX_EVENT: u64 = 1024 * 1024;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attached {
    clients: usize,
    current_tab: Option<u32>,
}

/// `zellij events` for one validated session, filtered to `types`; the first line is always `initial_state`.
pub(crate) fn events(session: &str, types: &[&str]) -> Result<Command> {
    if session.is_empty() || session.len() > 200 || session.chars().any(char::is_control) {
        return Err(Error::InvalidArgument);
    }
    let mut command = Command::new("zellij");
    command
        .arg(format!("--session={session}"))
        .args(["events", "--type"])
        .args(types);
    Ok(command)
}

pub fn count(session: &str) -> Result<Attached> {
    let command = events(session, &["client_detached"])?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(read_count(command, session, Duration::from_secs(3)))
}

async fn read_count(mut command: Command, session: &str, budget: Duration) -> Result<Attached> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let result = timeout(budget, async {
        let output = child.stdout.take().ok_or(Error::InvalidEvent)?;
        let mut line = Vec::new();
        BufReader::new(output.take(MAX_EVENT + 1))
            .read_until(b'\n', &mut line)
            .await?;
        if line.len() as u64 > MAX_EVENT || !line.ends_with(b"\n") {
            return Err(Error::InvalidEvent);
        }
        let event = serde_json::from_slice(&line).map_err(|_| Error::InvalidEvent)?;
        attached_clients(&event, session)
    })
    .await
    .map_err(|_| Error::InvalidEvent)
    .and_then(|result| result);
    // The CLI keeps waiting for events and does not read stdin.
    let _ = timeout(Duration::from_secs(1), child.kill()).await;
    result
}

fn attached_clients(event: &Value, session: &str) -> Result<Attached> {
    if event["event"] != "initial_state" || event["session_name"] != session {
        return Err(Error::InvalidEvent);
    }
    let clients = event["clients"].as_array().ok_or(Error::InvalidEvent)?;
    let mut ids = HashSet::new();
    let mut count = 0;
    let mut current_tab = None;
    for client in clients {
        let id = client["client_id"]
            .as_u64()
            .and_then(|id| u32::try_from(id).ok())
            .ok_or(Error::InvalidEvent)?;
        if !ids.insert(id) {
            return Err(Error::InvalidEvent);
        }
        match (client.get("tab_id"), client.get("pane_id")) {
            // A background session may retain a headless record. Like list-clients, count
            // only clients with a focused pane. Partial rows are ambiguous.
            (Some(Value::Null), Some(Value::Null)) => {}
            (Some(tab), Some(Value::String(pane))) if valid_pane(pane) => {
                let tab = tab
                    .as_u64()
                    .and_then(|tab| u32::try_from(tab).ok())
                    .ok_or(Error::InvalidEvent)?;
                count += 1;
                current_tab = (count == 1).then_some(tab);
            }
            _ => return Err(Error::InvalidEvent),
        }
    }
    Ok(Attached {
        clients: count,
        current_tab,
    })
}

fn valid_pane(pane: &str) -> bool {
    pane.strip_prefix("terminal_")
        .or_else(|| pane.strip_prefix("plugin_"))
        .is_some_and(|id| id.parse::<u32>().is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn counts_focused_clients_even_when_they_share_a_pane() {
        let headless = json!({"client_id":1,"tab_id":null,"pane_id":null});
        let focused = |id| json!({"client_id":id,"tab_id":0,"pane_id":"terminal_0"});
        let mut event =
            json!({"event":"initial_state","session_name":"owned","clients":[headless]});
        for count in 0..=2 {
            let attached = attached_clients(&event, "owned").unwrap();
            assert_eq!(attached.clients, count);
            assert_eq!(attached.current_tab, (count == 1).then_some(0));
            event["clients"]
                .as_array_mut()
                .unwrap()
                .push(focused(count + 2));
        }
    }

    #[test]
    fn refuses_other_sessions_and_incomplete_or_duplicate_client_rows() {
        let event =
            |clients| json!({"event":"initial_state","session_name":"owned","clients":clients});
        let client = json!({"client_id":1,"tab_id":0,"pane_id":"terminal_0"});
        assert!(attached_clients(&event(json!([client])), "another").is_err());
        for clients in [
            json!([client, client]),
            json!([{"client_id":1,"tab_id":0,"pane_id":null}]),
            json!([{"client_id":1,"pane_id":null}]),
            json!([{"client_id":1,"tab_id":0,"pane_id":"unknown"}]),
        ] {
            assert!(attached_clients(&event(clients), "owned").is_err());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_one_event_without_waiting_for_the_stream_to_exit() {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            "printf '%s\\n' '{\"event\":\"initial_state\",\"session_name\":\"owned\",\"clients\":[]}'; exec sleep 30",
        ]);
        assert_eq!(
            read_count(command, "owned", Duration::from_secs(1))
                .await
                .unwrap()
                .clients,
            0
        );
    }
}
