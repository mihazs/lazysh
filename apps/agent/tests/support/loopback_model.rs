//! A loopback stand-in for a model provider, so a real agent CLI runs a turn without an account.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::Child,
    time::{Duration, Instant},
};

/// Answers every request with the content type and body `answer` gives for its request line and body.
/// Returns the base URL; the thread ends with the test process.
pub fn serve(
    answer: impl Fn(&str, &str) -> (&'static str, String) + Send + 'static,
) -> std::string::String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut reader = BufReader::new(stream.unwrap());
            let mut request = String::new();
            if reader.read_line(&mut request).unwrap_or(0) == 0 {
                continue;
            }
            let mut length = 0;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            if reader.read_exact(&mut body).is_err() {
                continue;
            }
            let (kind, reply) = answer(&request, &String::from_utf8_lossy(&body));
            let _ = write!(
                reader.into_inner(),
                "HTTP/1.1 200 OK\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
        }
    });
    url
}

/// Waits for one turn of `child`, which must succeed; past the deadline it is killed.
pub fn finish(mut child: Child) {
    let deadline = Instant::now() + Duration::from_secs(180);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("the agent CLI turn did not end");
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(child.wait().unwrap().success());
}
