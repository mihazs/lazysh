//! The loopback model of the CLIs that speak the OpenAI Responses or chat completion, Anthropic Messages or
//! Gemini APIs: one short reply.
use crate::loopback_model;

fn event(name: &str, data: &str) -> String {
    format!("event: {name}\ndata: {{\"type\":\"{name}\",{data}}}\n\n")
}

fn reply(path: &str) -> String {
    if path.ends_with("/responses") {
        event("response.created", r#""response":{"id":"r"}"#)
            + &event(
                "response.output_item.done",
                r#""output_index":0,"item":{"type":"message","role":"assistant","id":"m","content":[{"type":"output_text","text":"ok"}]}"#,
            )
            + &event(
                "response.completed",
                r#""response":{"id":"r","usage":{"input_tokens":1,"input_tokens_details":null,"output_tokens":1,"output_tokens_details":null,"total_tokens":2}}"#,
            )
    } else if path.ends_with("/messages") {
        event(
            "message_start",
            r#""message":{"id":"m","type":"message","role":"assistant","model":"scripted","content":[],"stop_reason":null,"usage":{"input_tokens":1,"output_tokens":1}}"#,
        ) + &event(
            "content_block_start",
            r#""index":0,"content_block":{"type":"text","text":""}"#,
        ) + &event(
            "content_block_delta",
            r#""index":0,"delta":{"type":"text_delta","text":"ok"}"#,
        ) + &event("content_block_stop", r#""index":0"#)
            + &event(
                "message_delta",
                r#""delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}"#,
            )
            + &event("message_stop", r#""stop":true"#)
    } else if path.ends_with(":streamGenerateContent") {
        format!("data: {}\n\n", gemini("ok"))
    } else {
        let chunk = |delta: &str, finish: &str| {
            format!("data: {{\"id\":\"m\",\"object\":\"chat.completion.chunk\",\"created\":0,\"model\":\"scripted\",\"choices\":[{{\"index\":0,\"delta\":{delta},\"finish_reason\":{finish}}}]}}\n\n")
        };
        chunk(r#"{"role":"assistant","content":"ok"}"#, "null")
            + &chunk("{}", "\"stop\"")
            + "data: [DONE]\n\n"
    }
}

fn gemini(text: &str) -> String {
    serde_json::json!({"candidates":[{"content":{"role":"model","parts":[{"text":text}]},"finishReason":"STOP","index":0}],
        "usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}})
    .to_string()
}

/// The base URL of a model that answers every turn with one short text.
pub fn serve() -> String {
    format!("{}/v1", serve_root())
}

/// The same model for a CLI that appends the API version itself (Claude Code, Gemini CLI).
pub fn serve_root() -> String {
    loopback_model::serve(|request, _| {
        let mut words = request.split_whitespace();
        let (method, target) = (words.next(), words.next().unwrap_or_default());
        let path = target.split('?').next().unwrap_or_default();
        if method != Some("POST") {
            ("text/event-stream", String::new())
        } else if path.ends_with(":generateContent") {
            // Gemini CLI's side question after a turn: who speaks next.
            (
                "application/json",
                gemini(r#"{"next_speaker":"user","reasoning":"done"}"#),
            )
        } else {
            ("text/event-stream", reply(path))
        }
    })
}
