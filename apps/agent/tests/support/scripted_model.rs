//! The loopback model of the CLIs that speak the OpenAI Responses or chat completion APIs: one short reply.
use crate::loopback_model;

fn reply(path: &str) -> String {
    if path.ends_with("/responses") {
        let event = |name: &str, data: &str| {
            format!("event: {name}\ndata: {{\"type\":\"{name}\",{data}}}\n\n")
        };
        event("response.created", r#""response":{"id":"r"}"#)
            + &event(
                "response.output_item.done",
                r#""output_index":0,"item":{"type":"message","role":"assistant","id":"m","content":[{"type":"output_text","text":"ok"}]}"#,
            )
            + &event(
                "response.completed",
                r#""response":{"id":"r","usage":{"input_tokens":1,"input_tokens_details":null,"output_tokens":1,"output_tokens_details":null,"total_tokens":2}}"#,
            )
    } else {
        let chunk = |delta: &str, finish: &str| {
            format!("data: {{\"id\":\"m\",\"object\":\"chat.completion.chunk\",\"created\":0,\"model\":\"scripted\",\"choices\":[{{\"index\":0,\"delta\":{delta},\"finish_reason\":{finish}}}]}}\n\n")
        };
        chunk(r#"{"role":"assistant","content":"ok"}"#, "null")
            + &chunk("{}", "\"stop\"")
            + "data: [DONE]\n\n"
    }
}

/// The base URL of a model that answers every turn with one short text.
pub fn serve() -> String {
    let url = loopback_model::serve(|request, _| {
        let mut words = request.split_whitespace();
        let (method, path) = (words.next(), words.next().unwrap_or_default());
        let events = if method == Some("POST") {
            reply(path)
        } else {
            String::new()
        };
        ("text/event-stream", events)
    });
    format!("{url}/v1")
}
