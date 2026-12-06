"""The WebSocket server half that the stand-in browsers share (the relay is the client): the upgrade, with the
checks a real browser makes on `Host` and `Origin`, and the text messages that follow. Written beside a stand-in
browser by the test fixture, so that the script imports it by name."""
import base64, hashlib, os, struct


def read_exact(conn, n):
    data = b""
    while len(data) < n:
        chunk = conn.recv(n - len(data))
        if not chunk:
            raise EOFError
        data += chunk
    return data


def send(conn, opcode, payload):
    head = bytes([0x80 | opcode])
    if len(payload) < 126:
        head += bytes([len(payload)])
    elif len(payload) < 65536:
        head += bytes([126]) + struct.pack(">H", len(payload))
    else:
        head += bytes([127]) + struct.pack(">Q", len(payload))
    conn.sendall(head + payload)


def upgrade(conn, port, refuse=lambda path: None):
    """Read the upgrade request and answer it; true once the connection is a WebSocket. A browser refuses a `Host`
    that does not carry its real port and any `Origin`; `refuse(path)` may return the bytes of another answer, after
    waiting as long as it likes (a browser that waits for its user to allow the connection does)."""
    raw = b""
    while b"\r\n\r\n" not in raw:
        chunk = conn.recv(4096)
        if not chunk:
            return False
        raw += chunk
    lines = raw.split(b"\r\n\r\n")[0].decode().split("\r\n")
    headers = {k.lower(): v for k, v in (l.split(": ", 1) for l in lines[1:] if ": " in l)}
    if headers.get("host") != f"127.0.0.1:{port}" or "origin" in headers:
        conn.sendall(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
        return False
    # One line per connection that got this far, so that a test can tell a single attempt from a retry.
    with open(os.path.join(os.environ["FAKE_BROWSER_DIR"], "connections"), "a") as record:
        record.write(lines[0].split(" ")[1] + "\n")
    other = refuse(lines[0].split(" ")[1])
    if other is not None:
        conn.sendall(other)
        return False
    # FAKE_WS_ACCEPT=wrong: whatever answers on the port is not a WebSocket server that saw this key.
    key = "not the client's key" if os.environ.get("FAKE_WS_ACCEPT") == "wrong" else headers["sec-websocket-key"]
    accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
    conn.sendall(f"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n".encode())
    return True


def messages(conn):
    """The client's text messages, until it closes; a ping is answered."""
    while True:
        b0, b1 = read_exact(conn, 2)
        length = b1 & 0x7F
        if length == 126:
            length = struct.unpack(">H", read_exact(conn, 2))[0]
        elif length == 127:
            length = struct.unpack(">Q", read_exact(conn, 8))[0]
        mask = read_exact(conn, 4)
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(read_exact(conn, length)))
        opcode = b0 & 0x0F
        if opcode == 8:
            return
        if opcode == 9:
            send(conn, 10, payload)
        elif opcode == 1:
            yield payload.decode()
