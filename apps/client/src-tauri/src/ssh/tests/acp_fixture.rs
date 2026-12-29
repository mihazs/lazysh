//! Owned SSH channel to the real companion with an isolated synthetic provider.
use super::*;
use std::{os::unix::fs::PermissionsExt, path::Path};
use tauri::Manager;

pub(super) fn environment(directory: &Path) -> String {
    let settings = transcript_image_fixture::companion_path(directory);
    let agy = directory.join("bin/agy");
    let script = r##"#!/bin/sh
IFS= read -r init
if [ -f '@DIR@/started' ]; then
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"sessionCapabilities":{"resume":{}}}}}'
  resume=1
  IFS= read -r resume_request
  case "$resume_request" in *'"method":"session/resume"'*'"sessionId":"ssh-owned"'*) ;; *) exit 4 ;; esac
  case "$resume_request" in *'"cwd":"@DIR@"'*) ;; *) exit 5 ;; esac
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{}}'
else
  : > '@DIR@/started'
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}'
  IFS= read -r new
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ssh-owned"}}'
fi
IFS= read -r prompt
# The resumed turn is longer than one client frame and must arrive as one message.
if [ -n "${resume-}" ]; then [ "${#prompt}" -gt 40000 ] || exit 7; fi
printf '%s\n' '{"jsonrpc":"2.0","id":"permission-1","method":"session/request_permission","params":{"sessionId":"ssh-owned","toolCall":{"toolCallId":"tool-1","title":"Read","rawInput":{"path":"/owned"}},"options":[{"kind":"reject_once","name":"Reject once","optionId":"deny"}]}}'
IFS= read -r decision
case "$decision" in *'"id":"permission-1"'*'"optionId":"deny"'*'"outcome":"selected"'*) ;; *) exit 6 ;; esac
printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}'
IFS= read -r end
"##.replace("@DIR@", directory.to_str().unwrap());
    fs::write(&agy, script).unwrap();
    fs::set_permissions(agy, fs::Permissions::from_mode(0o755)).unwrap();
    settings
}

async fn next(
    app: &tauri::App<tauri::test::MockRuntime>,
    access: &AccessLease,
    host: &str,
    id: &str,
) -> serde_json::Value {
    timeout(
        Duration::from_secs(5),
        crate::acp_sessions::acp_next(access.clone(), app.state(), host.into(), id.into()),
    )
    .await
    .unwrap()
    .unwrap()
    .into_inner()
    .unwrap()
}

pub(super) async fn verify(
    app: &tauri::App<tauri::test::MockRuntime>,
    host: &str,
    directory: &Path,
) {
    use crate::acp_sessions::{acp_close, acp_decide, acp_open, acp_prompt, acp_resume};
    let access = access_lease();
    let opened = timeout(
        Duration::from_secs(15),
        acp_open(
            access.clone(),
            app.state(),
            app.state(),
            app.state(),
            host.into(),
            directory.display().to_string(),
            Some(true),
            None,
        ),
    )
    .await
    .unwrap()
    .unwrap()
    .into_inner()
    .unwrap();
    let opened = serde_json::to_value(opened).unwrap();
    assert_eq!(opened["sessionId"], "ssh-owned");
    let id = opened["id"].as_str().unwrap().to_owned();
    for turn in 0..2 {
        if turn == 1 {
            acp_resume(access.clone(), app.state(), host.into(), id.clone(), None)
                .await
                .unwrap()
                .into_inner()
                .unwrap();
            let resumed = next(app, &access, host, &id).await;
            assert_eq!(resumed["type"], "resumed");
        }
        acp_prompt(
            access.clone(),
            app.state(),
            app.state(),
            app.state(),
            host.into(),
            id.clone(),
            if turn == 0 {
                "hello".into()
            } else {
                "long ".repeat(10_000)
            },
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        assert_eq!(next(app, &access, host, &id).await["type"], "accepted");
        let request = next(app, &access, host, &id).await;
        assert_eq!(request["type"], "permission");
        assert_eq!(request["request"]["input"]["path"], "/owned");
        assert_eq!(request["request"]["options"][0]["name"], "Reject once");
        acp_decide(
            access.clone(),
            app.state(),
            host.into(),
            id.clone(),
            request["request"]["token"].as_str().unwrap().into(),
            "deny".into(),
        )
        .await
        .unwrap()
        .into_inner()
        .unwrap();
        for expected in ["permissionClosed", "finished"] {
            assert_eq!(next(app, &access, host, &id).await["type"], expected);
        }
    }
    acp_close(access, app.state(), host.into(), id, None)
        .await
        .unwrap()
        .into_inner()
        .unwrap();
}
