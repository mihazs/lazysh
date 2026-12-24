//! One accountless turn of a real agent CLI against a scripted loopback model, serving the OpenAI Responses and
//! chat completion APIs.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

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

/// The base URL of a model that answers every turn with one short text. The thread ends with the test process.
pub fn serve() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut reader = BufReader::new(stream.unwrap());
            let (mut request, mut length) = (String::new(), 0);
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if request.is_empty() {
                    request = line.clone();
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            if reader.read_exact(&mut body).is_err() {
                continue;
            }
            let mut words = request.split_whitespace();
            let (method, path) = (words.next(), words.next().unwrap_or_default());
            let (status, events) = if method == Some("POST") {
                ("200 OK", reply(path))
            } else {
                ("404 Not Found", String::new())
            };
            let _ = write!(
                reader.into_inner(),
                "HTTP/1.1 {status}\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{events}",
                events.len()
            );
        }
    });
    url
}

/// Runs `command` to a successful end, killing a turn that does not finish.
pub fn finish(command: &mut Command) {
    let mut child = command.stdin(Stdio::null()).spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(180);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("the turn did not end");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(child.wait().unwrap().success());
}
