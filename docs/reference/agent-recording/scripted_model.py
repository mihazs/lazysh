"""What the session recorders share: the stand-in model's Anthropic and OpenAI Chat Completions replies, and file writing.

record.sh binds this beside the recorder's record.py inside its sandbox. Stdlib only.
"""
import json, os, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 18080
URL = f"http://127.0.0.1:{PORT}"


class ScriptedModel(BaseHTTPRequestHandler):
    """`call` is the next tool call as (name, arguments), or None for the text `reply`; a recorder's do_POST picks it."""
    protocol_version = "HTTP/1.1"
    log_message = lambda *a: None  # noqa: E731

    def body(self):
        return json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))) or b"{}")

    def send(self, content_type, body, status=200):
        self.send_response(status)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def events(self, *events):
        self.send("text/event-stream", "".join(
            (f"event: {name}\n" if name else "") + f"data: {data if isinstance(data, str) else json.dumps(data)}\n\n"
            for name, data in events).encode())

    def do_GET(self):
        self.send("application/json", b'{"data":[],"models":[]}')

    def anthropic(self, body, call, reply, call_id):
        start, delta = (({"type": "tool_use", "id": f"toolu_{call_id}", "name": call[0], "input": {}},
                         {"type": "input_json_delta", "partial_json": json.dumps(call[1])}) if call
                        else ({"type": "text", "text": ""}, {"type": "text_delta", "text": reply}))
        message = {"id": f"msg_{time.time_ns()}", "type": "message", "role": "assistant", "model": body.get("model"),
                   "content": [], "stop_reason": None, "usage": {"input_tokens": 10, "output_tokens": 1}}
        self.events(*[(e["type"], e) for e in (
            {"type": "message_start", "message": message},
            {"type": "content_block_start", "index": 0, "content_block": start},
            {"type": "content_block_delta", "index": 0, "delta": delta},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "tool_use" if call else "end_turn"}, "usage": {"output_tokens": 3}},
            {"type": "message_stop"})])

    def chat(self, body, call, reply, call_id):
        delta = {"role": "assistant", "content": reply} if not call else {"role": "assistant", "tool_calls": [
            {"index": 0, "id": f"call_{call_id}", "type": "function", "function": {"name": call[0], "arguments": json.dumps(call[1])}}]}
        self.chunk(body.get("model"), delta, "tool_calls" if call else "stop")

    def chunk(self, model, delta, reason, **last):
        """One streamed Chat Completions reply; `last` joins the closing chunk."""
        base = {"id": "mock", "object": "chat.completion.chunk", "created": int(time.time()), "model": model}
        self.events(("", {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}),
                    ("", {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": reason}], **last}),
                    ("", "[DONE]"))


def serve(model):
    server = ThreadingHTTPServer(("127.0.0.1", PORT), model)
    threading.Thread(target=server.serve_forever, daemon=True).start()


def write(path, text, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as out:
        out.write(text)
    os.chmod(path, mode)


def jsonl(path, records):
    write(path, "".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) + "\n" for r in records))
