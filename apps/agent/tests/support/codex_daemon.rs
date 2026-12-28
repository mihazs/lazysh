//! A stand-in for the Codex app-server daemon: WebSocket on the Unix socket of a Codex home. The test
//! scripts every answer, so what the watcher asks and in which order is what the test reads.
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

pub struct Daemon(UnixListener);

impl Daemon {
    /// Listen as Codex does: a short socket, linked from the home's control directory.
    pub fn listen(home: &Path) -> Self {
        let control = home.join("app-server-control");
        std::fs::create_dir_all(&control).unwrap();
        let socket: PathBuf = home.join("d.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        listener.set_nonblocking(true).unwrap();
        std::os::unix::fs::symlink(socket, control.join("app-server-control.sock")).unwrap();
        Self(listener)
    }

    /// The next client, its WebSocket upgrade answered.
    pub fn accept(&self) -> Client {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut stream = loop {
            match self.0.accept() {
                Ok((stream, _)) => break stream,
                Err(_) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Err(error) => panic!("no client: {error}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut head = Vec::new();
        let mut byte = [0];
        while !head.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            head.push(byte[0]);
        }
        stream
            .write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n")
            .unwrap();
        Client(stream)
    }
}

pub struct Client(UnixStream);

impl Client {
    /// The client's next message; `None` once it has closed the connection.
    pub fn read(&mut self) -> Option<Value> {
        let mut head = [0; 2];
        self.0.read_exact(&mut head).ok()?;
        assert_eq!(head[0] & 0x80, 0x80, "a client frame is final");
        assert_eq!(head[1] & 0x80, 0x80, "a client frame is masked");
        let mut length = usize::from(head[1] & 0x7f);
        if length == 126 {
            let mut bytes = [0; 2];
            self.0.read_exact(&mut bytes).ok()?;
            length = usize::from(u16::from_be_bytes(bytes));
        }
        let mut mask = [0; 4];
        self.0.read_exact(&mut mask).ok()?;
        let mut payload = vec![0; length];
        self.0.read_exact(&mut payload).ok()?;
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
        Some(serde_json::from_slice(&payload).unwrap())
    }

    pub fn send(&mut self, message: Value) {
        let payload = message.to_string().into_bytes();
        let mut frame = vec![0x81, 126];
        frame.extend(u16::try_from(payload.len()).unwrap().to_be_bytes());
        frame.extend(payload);
        self.0.write_all(&frame).unwrap();
    }

    /// Answer the request that must be the client's next one, and return its parameters.
    pub fn answer(&mut self, method: &str, result: Value) -> Value {
        let request = self.read().expect(method);
        assert_eq!(request["method"], method);
        self.send(json!({"id":request["id"],"result":result}));
        request["params"].clone()
    }

    /// The opening every client makes, up to the list of threads the daemon runs.
    pub fn greet(&mut self, loaded: &[&str]) {
        let hello = self.answer("initialize", json!({"userAgent":"fixture"}));
        // Any other name would replace the identity of the person's model requests.
        assert_eq!(hello["clientInfo"]["name"], "codex_app_server_daemon");
        assert_eq!(self.read().unwrap()["method"], "initialized");
        self.answer("thread/loaded/list", json!({"data":loaded}));
    }
}
