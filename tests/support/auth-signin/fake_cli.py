import base64, hashlib, http.server, json, secrets, subprocess, sys, threading, urllib.parse, urllib.request
mode, idp, result = sys.argv[1], sys.argv[2], sys.argv[3]
if mode == 'device':
    print('Open ' + idp + '/device and enter the code ABCD-1234', flush=True)
    urllib.request.urlopen(idp + '/device').read()
    open(result, 'w').write('{"device": true}')
    print('Login complete', flush=True)
    sys.exit(0)
verifier = secrets.token_urlsafe(32)
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
state = 'STATE-' + secrets.token_hex(6)
got = {}
done = threading.Event()
class Callback(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        url = urllib.parse.urlparse(self.path); query = urllib.parse.parse_qs(url.query)
        if url.path == '/oauth/callback' and query.get('state') == [state] and 'code' in query:
            got['code'] = query['code'][0]
            body = b'<p>You can close this window.</p>'
            self.send_response(200); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
            done.set()
        else:
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers()
# Like the AWS CLI: all interfaces, a random port, one callback path.
server = http.server.ThreadingHTTPServer(('', 0), Callback)
port = server.server_address[1]
redirect = 'http://127.0.0.1:%d/oauth/callback' % port
browser_idp = sys.argv[5] if len(sys.argv) > 5 else idp
authorize = browser_idp + '/authorize?' + urllib.parse.urlencode({'client_id': 'fake-cli', 'response_type': 'code', 'redirect_uri': redirect, 'state': state, 'code_challenge': challenge, 'code_challenge_method': 'S256'})
threading.Thread(target=server.serve_forever, daemon=True).start()
if mode == 'open':
    # A tool that only launches a browser: the address is never printed.
    print('Opening your browser...', flush=True)
    subprocess.run(['xdg-open', authorize], check=True)
else:
    print('Browser will not be automatically opened.\nPlease visit the following URL:\n\n' + authorize + '\n\nWaiting for authorization...', flush=True)
if not done.wait(float(sys.argv[4]) if len(sys.argv) > 4 else 20):
    print('Timed out waiting for the browser', flush=True)
    sys.exit(3)
request = urllib.request.Request(idp + '/token', data=json.dumps({'code': got['code'], 'redirect_uri': redirect, 'code_verifier': verifier}).encode(), method='POST')
token = json.load(urllib.request.urlopen(request))['access_token']
open(result, 'w').write(json.dumps({'access_token': token, 'redirect_uri': redirect}))
print('Login complete', flush=True)
