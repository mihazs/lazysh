"""Serve the real app's Tauri terminal surface fixture on its development URL."""
import http.server
import queue
import socketserver
import threading
from pathlib import Path


class Server(http.server.ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer looks up its own host name here, which makes macOS ask for local network access over the window under test.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def start(port=1420):
    """Return the server and the page's command and response queues."""
    html = Path(__file__).with_name("app-page.html").read_bytes()
    commands, replies = queue.Queue(), queue.Queue()

    class Page(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/":
                body = html
            elif self.path == "/next":
                body = commands.get().encode()
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html" if self.path == "/" else "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            replies.put(self.rfile.read(int(self.headers["Content-Length"])).decode())
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = Server(("127.0.0.1", port), Page)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, commands, replies
