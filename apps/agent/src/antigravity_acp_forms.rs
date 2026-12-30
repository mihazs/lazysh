//! ACP form validation, for the `elicitation/create` request `agy acp` sends for its questions.
use lazysh_common::acp_form::{bounded_text, AcpForm};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[cfg(not(any(test, feature = "acp-form-test-fixtures")))]
const TTL: Duration = Duration::from_secs(60);
#[cfg(any(test, feature = "acp-form-test-fixtures"))]
const TTL: Duration = Duration::from_secs(1);

struct Pending {
    id: Value,
    token: String,
    session: String,
    turn: u64,
    form: AcpForm,
    deadline: Instant,
}
#[derive(Default)]
pub(crate) struct Forms {
    pending: Option<Pending>,
}
impl Forms {
    /// Admit one bounded form on the owned active session; other scopes and URL mode are unsupported.
    pub(crate) fn request(&mut self, message: &Value, session: &str, turn: u64) -> Option<Value> {
        if turn == 0
            || self.pending.is_some()
            || message.get("jsonrpc")?.as_str()? != "2.0"
            || message.get("method")?.as_str()? != "elicitation/create"
            || message.pointer("/params/sessionId")?.as_str()? != session
            || message.pointer("/params/mode")?.as_str()? != "form"
            || message.pointer("/params/requestId").is_some()
        {
            return None;
        }
        let id = message.get("id")?.clone();
        if !(id.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 256)
            || id.is_i64()
            || id.is_u64())
        {
            return None;
        }
        let prompt = bounded_text(message.pointer("/params/message")?, 2000)?;
        let tool = match message.pointer("/params/toolCallId") {
            None | Some(Value::Null) => None,
            Some(value) => Some(bounded_text(value, 256)?),
        };
        let schema = message.pointer("/params/requestedSchema")?;
        let form = AcpForm::parse(schema)?;
        let token = uuid::Uuid::new_v4().to_string();
        let display = json!({"token":token,"message":prompt,"toolCallId":tool,"schema":schema,"expiresInSeconds":TTL.as_secs()});
        self.pending = Some(Pending {
            id,
            token,
            session: session.to_owned(),
            turn,
            form,
            deadline: Instant::now() + TTL,
        });
        Some(display)
    }
    /// Consume one live authority only on a valid explicit response.
    pub(crate) fn answer(
        &mut self,
        session: &str,
        turn: u64,
        token: &str,
        action: &str,
        content: Option<&Value>,
    ) -> Option<Value> {
        let p = self.pending.as_ref()?;
        if p.session != session
            || p.turn != turn
            || p.token != token
            || p.deadline <= Instant::now()
        {
            return None;
        }
        let result = match (action, content) {
            ("accept", Some(value)) if p.form.validate(value) => {
                json!({"action":"accept","content":value})
            }
            ("decline" | "cancel", None) => json!({"action":action}),
            _ => return None,
        };
        let id = self.pending.take()?.id;
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
    pub(crate) fn deadline(&self) -> Option<Instant> {
        self.pending.as_ref().map(|p| p.deadline)
    }
    pub(crate) fn token(&self) -> Option<&str> {
        self.pending.as_ref().map(|p| p.token.as_str())
    }
    /// Invalidate pending authority when the owning turn ends or is cancelled.
    pub(crate) fn cancel(&mut self) -> Option<Value> {
        let id = self.pending.take()?.id;
        Some(json!({"jsonrpc":"2.0","id":id,"result":{"action":"cancel"}}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        process::Command,
        time::timeout,
    };

    fn request(schema: Value) -> Value {
        json!({"jsonrpc":"2.0","id":"q1","method":"elicitation/create","params":{"sessionId":"owned","mode":"form","message":"Choose a strategy","requestedSchema":schema}})
    }
    fn schema() -> Value {
        json!({"type":"object","properties":{"strategy":{"type":"string","enum":["safe","fast"]},"count":{"type":"integer","minimum":1,"maximum":3},"ready":{"type":"boolean"},"tags":{"type":"array","items":{"type":"string","enum":["one","two"]}}},"required":["strategy","count"]})
    }
    #[test]
    fn validates_schema_answers_and_stale_authority() {
        let mut engine = Forms::default();
        let frame = request(schema());
        assert!(engine.request(&frame, "owned", 0).is_none());
        assert!(engine.request(&frame, "other", 3).is_none());
        let display = engine.request(&frame, "owned", 3).unwrap();
        let token = display["token"].as_str().unwrap();
        assert!(engine.request(&frame, "owned", 3).is_none());
        for content in [
            json!({"strategy":"unknown","count":1}),
            json!({"strategy":"safe","count":4}),
            json!({"strategy":"safe"}),
            json!({"strategy":"safe","count":1,"extra":true}),
            json!({"strategy":"safe","count":1,"tags":["invalid"]}),
        ] {
            assert!(engine
                .answer("owned", 3, token, "accept", Some(&content))
                .is_none());
        }
        assert!(engine
            .answer("owned", 3, "wrong", "decline", None)
            .is_none());
        assert!(engine.answer("other", 3, token, "decline", None).is_none());
        assert!(engine.answer("owned", 4, token, "decline", None).is_none());
        let response = engine
            .answer(
                "owned",
                3,
                token,
                "accept",
                Some(&json!({"strategy":"safe","count":2,"ready":true,"tags":["one","two"]})),
            )
            .unwrap();
        assert_eq!(response["result"]["content"]["count"], 2);
        assert!(engine.answer("owned", 3, token, "decline", None).is_none());
        let next = engine.request(&frame, "owned", 3).unwrap();
        assert_ne!(next["token"], token);
        engine.pending.as_mut().unwrap().deadline = Instant::now();
        assert!(engine
            .answer(
                "owned",
                3,
                next["token"].as_str().unwrap(),
                "accept",
                Some(&json!({}))
            )
            .is_none());
        assert_eq!(engine.cancel().unwrap()["result"]["action"], "cancel");
        assert!(engine.cancel().is_none());
        let next = engine.request(&frame, "owned", 3).unwrap();
        let token = next["token"].as_str().unwrap();
        assert!(engine
            .answer("owned", 3, token, "decline", Some(&json!({})))
            .is_none());
        assert_eq!(
            engine.answer("owned", 3, token, "decline", None).unwrap()["result"]["action"],
            "decline"
        );
    }
    #[test]
    fn validates_titled_enum_values_without_discarding_labels() {
        let schema = json!({"type":"object","properties":{"choice":{"type":"string","oneOf":[{"const":"a","title":"Alpha"},{"const":"b","title":"Beta"}]}},"required":["choice"]});
        let mut engine = Forms::default();
        let display = engine.request(&request(schema), "owned", 3).unwrap();
        assert_eq!(
            display["schema"]["properties"]["choice"]["oneOf"][1]["title"],
            "Beta"
        );
        let token = display["token"].as_str().unwrap();
        assert!(engine
            .answer("owned", 3, token, "accept", Some(&json!({"choice":"Beta"})))
            .is_none());
        assert!(engine
            .answer("owned", 3, token, "accept", Some(&json!({"choice":"b"})))
            .is_some());
    }

    #[test]
    fn rejects_unsupported_or_unsafe_schema_without_approval() {
        for definition in [
            json!({"type":"string","pattern":".*"}),
            json!({"type":"string","format":"unknown"}),
            json!({"type":"array","items":{"enum":["a"]}}),
            json!({"type":"string","enum":["a","a"]}),
        ] {
            let schema = json!({"type":"object","properties":{"value":definition}});
            assert!(Forms::default()
                .request(&request(schema), "owned", 3)
                .is_none());
        }
        assert!(Forms::default()
            .request(&request(json!({"type":4,"properties":{}})), "owned", 3)
            .is_none());
        let mut frame = request(schema());
        frame["params"]["mode"] = json!("url");
        assert!(Forms::default().request(&frame, "owned", 3).is_none());
    }
    #[test]
    #[ignore = "owned child process for the ACP stdio test"]
    fn owned_stdio_child() {
        if std::env::var_os("LAZYSH_OWNED_ACP_STDIO").is_none() {
            return;
        }
        use std::io::Write;
        let frame = request(
            json!({"type":"object","properties":{"choice":{"type":"string","enum":["a","b"]}},"required":["choice"]}),
        );
        println!("{frame}");
        std::io::stdout().flush().unwrap();
        let mut answer = String::new();
        std::io::stdin().read_line(&mut answer).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&answer).unwrap(),
            json!({"jsonrpc":"2.0","id":"q1","result":{"action":"accept","content":{"choice":"b"}}})
        );
    }

    #[tokio::test]
    async fn owned_stdio_fixture_receives_only_explicit_correlated_response() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "--nocapture",
                "--quiet",
                "antigravity_acp_forms::tests::owned_stdio_child",
            ])
            .env("LAZYSH_OWNED_ACP_STDIO", "1")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let line = timeout(Duration::from_secs(2), async {
            let mut line = String::new();
            // The Rust test runner prints its own short preamble before the child frame.
            for _ in 0..4 {
                line.clear();
                assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
                if line.starts_with('{') {
                    return line;
                }
            }
            panic!("owned ACP child did not send its JSON frame");
        })
        .await
        .unwrap();
        let mut engine = Forms::default();
        let display = engine
            .request(&serde_json::from_str::<Value>(&line).unwrap(), "owned", 3)
            .unwrap();
        let token = display["token"].as_str().unwrap();
        assert!(engine
            .answer(
                "owned",
                3,
                token,
                "accept",
                Some(&json!({"choice":"invalid"}))
            )
            .is_none());
        let response = engine
            .answer("owned", 3, token, "accept", Some(&json!({"choice":"b"})))
            .unwrap();
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(format!("{response}\n").as_bytes())
            .await
            .unwrap();
        assert!(timeout(Duration::from_secs(2), child.wait())
            .await
            .unwrap()
            .unwrap()
            .success());
    }
}
