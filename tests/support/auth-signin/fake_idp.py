import base64, hashlib, http.server, json, secrets, sys, urllib.parse
codes = {}
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def reply(self, status, body, kind='application/json'):
        data = body.encode()
        self.send_response(status); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        url = urllib.parse.urlparse(self.path); query = urllib.parse.parse_qs(url.query)
        if url.path == '/authorize':
            code = secrets.token_hex(8)
            codes[code] = {'redirect_uri': query['redirect_uri'][0], 'challenge': query['code_challenge'][0]}
            target = query['redirect_uri'][0] + '?' + urllib.parse.urlencode({'code': code, 'state': query['state'][0]})
            self.send_response(302); self.send_header('Location', target); self.send_header('Content-Length', '0'); self.end_headers()
        elif url.path == '/device':
            self.reply(200, 'enter the code', 'text/plain')
        else:
            self.reply(404, '{}')
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        entry = codes.pop(body.get('code'), None)
        verifier = hashlib.sha256(body.get('code_verifier', '').encode()).digest()
        challenge = base64.urlsafe_b64encode(verifier).rstrip(b'=').decode()
        # RFC 6749 4.1.3: the redirect URI must be exactly the one the authorization request used.
        if entry and entry['redirect_uri'] == body.get('redirect_uri') and entry['challenge'] == challenge:
            self.reply(200, json.dumps({'access_token': 'TOKEN-' + secrets.token_hex(6)}))
        else:
            self.reply(400, json.dumps({'error': 'invalid_grant'}))
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
print(server.server_address[1], flush=True)
server.serve_forever()
