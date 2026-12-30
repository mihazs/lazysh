# Rex server API discovery

Tracks [issue #452](https://github.com/mihazs/lazysh/issues/452). This page records what the pinned Rex 1.0.1 server itself reports about its API, and what the experimental `lazysh-agent rex` commands and the app's Rex list do with it. Nothing here certifies any real-device workflow.

## Experimental terminal attach

Rex 1.0.1 ships no terminal client for Linux (`rex block stream` answers "not implemented"), so the host companion provides one. Run it in any terminal on the host, such as a lazysh SSH session; an app-managed companion is run by its full path (see [Configure the companion](../how-to/configure-companion.md)).

```sh
lazysh-agent rex list                      # sessions and terminal blocks, as JSON
lazysh-agent rex attach block:<uuid>       # the full id from the list; Ctrl+\ detaches
```

`--socket PATH` names the server's Unix socket when it is not at `$REX_RUNTIME_DIR/server.sock`, `$XDG_RUNTIME_DIR/rex/server.sock` or `~/.local/state/rex/run/server.sock`.

- Attaching takes the block's size; detaching, or closing the terminal, gives it back to the previous owner. The program keeps running, and attaching again repaints it.
- The paint on attach is the screen and at most 256 KiB of the newest scrollback. Output printed in the instant between that paint and the start of the live stream can be missing until the program redraws.
- Questions a program asks the terminal (device attributes, cursor position, colors, clipboard reads) are answered by the Rex server only; they are not passed to your terminal.
- A dropped server connection ends the command; run `attach` again. It never starts or stops a server and never creates, closes or rearranges sessions, windows or blocks.
- Only the Unix socket is used, so access is that of the host account that runs the command. Rex's `--allow-anonymous`, Tailscale and pairing listeners are not used.
- Limits: verified with Rex 1.0.1 (API revision 31) on Linux x64 only; macOS is untested and Windows has no command. An older server is refused. Typed bytes that are not UTF-8 are replaced. Agent reports and approvals name the exact block ([how, and the limits](../multiplexers.md#rex-experimental)). No agent transcript view or input action is bound to a Rex block.

### In the app

On an SSH session, Sessions shows **Rex (experimental)**. **List Rex sessions** runs `lazysh-agent rex list` on the host and names each terminal block with its session and block labels and its full block id. **Attach** opens a new terminal tab on the same connection that runs `lazysh-agent rex attach` for that exact block. Reconnect and workspace restore attach the same block id again, after checking that the host still lists it; they never create one.

- It needs a companion with the `rex` command on a Linux or macOS host, and a running server.
- Not offered on This device, as a host default, on the connect sheet, or for starting agents. A Rex tab has no tab strip, multiplexer gestures, history reader, Jump To or agent input.
- The app side is covered with a scripted SSH host; it has not been run against a real Rex server from an Android or desktop client.

### Test against the real server

```sh
LAZYSH_REX_BIN=/path/to/rex cargo test -p lazysh-agent --test rex -- --ignored
```

It starts a throwaway server in a temporary directory and checks exact-block input, size restoration, reattach, the replay bound, program exit, a killed session client cleanup, and that hooks and approvals are bound to the block, with the server started from an environment that carries tmux, Zellij, Herdr and launched-terminal variables. Without `LAZYSH_REX_BIN`, the other cases of that file run against a scripted server, which proves the client's handling and not compatibility. The pinned executable is `/usr/bin/rex` inside the package below.

## Evidence level

**Runtime-observed** on 2026-12-18: a read-only run of the pinned server. The wire details below also come from the server's own `GET /llms.txt` and `GET /api/help` output (API revision 31), so they are **documented by the server** and match the vendor's [server API page](https://www.superlogical.com/rex/docs/automate/server-api) and [remote access page](https://www.superlogical.com/rex/docs/linux/remote-access). Behavior that was not exercised is marked as documented only.

## Pinned artifact

| Item | Value |
| --- | --- |
| Package | `rex_1.0.1_amd64.deb` from the vendor's signed stable Debian index |
| Package SHA-256 | `184bdd3c16baac8f9aa5b9624b129962ad3e9e6b717b13a6388be1ee07a13810` (matched the downloaded file) |
| `rex version` | `rex 1.0.1`, commit `fd6318a2a8b1aeb29f554dc25d55aaaa8febbdb0`, built `2026-12-03T16:21:45Z`, API revision 31 (supports 0 to 31) |
| `server.version` | `platform: linux_amd64`, `dirty: false`, `api_revision: 31` |

Obtaining it needs no account, license or beta access. The package carries one 52 MB executable, `/usr/bin/rex`, plus systemd units, PAM and ssh_config snippets and terminfo entries.

## How it was run

The package was unpacked into a scratch directory (never installed) and `rex server run` was started inside `unshare -Urnmp` (new user, network, mount and PID namespaces; no network interface, tmpfs runtime directory, isolated `HOME`). The server was started with `--no-fs --restore=false`. Only `server.version`, `server.status`, `server.whoami`, `rex api list --json`, `GET /api/help`, `GET /llms.txt` and a WebSocket upgrade probe of `/api/control` were issued. No session, window or block was created, no input was sent, and nothing was written outside the scratch directory. The server needed no sign-in and made no network access (the namespace had none).

Reproduce:

```sh
unshare -Urnmp --fork --kill-child sh -c '
  mount -t tmpfs tmpfs /mnt; mkdir /mnt/r /mnt/s
  export HOME=$(mktemp -d) REX_RUNTIME_DIR=/mnt/r XDG_RUNTIME_DIR=/mnt/r
  rex server run --state-dir /mnt/s --no-fs --restore=false &
  until [ -S /mnt/r/server.sock ]; do sleep 0.2; done
  rex --autostart=false api list --json > api.json
  curl -s --unix-socket /mnt/r/server.sock http://localhost/llms.txt > llms.txt'
```

`REX_RUNTIME_DIR` must name a short path: the server refuses a Unix socket path over 108 bytes.

## Contract

| Question | Answer |
| --- | --- |
| Discovery | `GET /api/help` returns `{http, methods, block_types}` as JSON: 82 methods, each with `name`, `description`, `input_schema`, `output_schema`, `request_example`, `response_example`, `validation_notes`; 3 block creators with their own methods. `GET /llms.txt` and `/llms.html` serve the same reference. `rex api list --json` prints the same document. |
| Transport | HTTP on one address: a Unix socket (`$XDG_RUNTIME_DIR/rex/server.sock`, mode 0600) by default; other listeners are `--listen`/`--extra-listen` `unix`, `http`, `tailnet`, `tailnet-serve`, `login-server`. A remote client goes through `ssh://[USER@]HOST[:PORT][/SOCKET]` (the CLI runs the system `ssh`) or a network listener. |
| Authentication | None in the protocol. The server trusts how the caller connected. `server.whoami` reports the principal `kind`: `peer` (Unix socket credentials, observed: `uid 0 over unix`, admission `peer_credentials`), `tailscale`, `paired_device`, `windows_peer` or `anonymous`. Plain TCP admits callers only with `--allow-anonymous`, which gives every connection full access. The vendor calls a real authentication system a planned limitation and recommends SSH. A refused caller gets HTTP 403 with `{"error": "..."}`. |
| Control framing | `GET /api/control` upgrades to a WebSocket with subprotocol `rex.control.v1` (observed: `101` with `Sec-WebSocket-Protocol: rex.control.v1`; a plain GET answers `426`). Each message is one JSON object in one text frame. Client sends one `hello` within 5 s (under 512 bytes, uncompressed, `api_revision` and `api_min_revision`), then only `{"type":"request","id","method","payload"}`. Server sends `welcome`, `response` (`id`, `seq`, `payload` or `error`) and `event` (`seq` from 1, gapless). Unknown message types are skipped. Binary frames close the connection (1003). |
| Size limits | `max_message_bytes` is 1,048,576 on this server and never below 65,536. A larger response fails with `too_large` and keeps the connection; a larger request closes it (1009); a larger event becomes `event_dropped`. An event backlog over 8 MiB closes the connection (1008). `com.superlogical.terminal.format` can return a blob id; `blob_read` pages it (default 48 KiB, at most 960 KiB). Data frames carry 1 to 65,536 bytes. Server caps: 64 sessions, 1,024 blocks, 64 windows per session, 64 panes per window (flags `--max-*`). Terminal size is 1 to 65535 columns and rows. |
| Keepalive and reconnect | Server pings every 120 s, waits 60 s, closes after 3 misses (1001). The `reconnect_token` in `welcome` resumes the client (attachments, ID, owned blocks) for 60 s; events during the gap are lost and `seq` restarts at 1, so state must be re-read. Closing with a close frame ends the client immediately. |
| IDs | `session:<uuid>`, `window:<uuid>`, `block:<uuid>`, `client:<uuid>`, plus layer IDs. Never reused, stable. Labels are separate, user-chosen and non-unique, so lookup by label can be `ambiguous` (`target.resolve` reports `resolved`, `not_found` or `ambiguous`). A block ID alone names its session. |
| Attachment | Methods taking `session_id` fail with `conflict` until the connection calls `session.attach` or `session.bootstrap`; `session.attach_all` is not enough for `data.connect`, `session.own_block` and `session.disown_block`. Responses and events reconcile by `seq` and the view `revision`. |
| Terminal output stream | `data.connect` returns a single-use 16-byte ticket (22 base64url characters, valid 60 s, same user only). The client opens `GET /api/data` with subprotocol `rex.data.terminal.v1` (never compressed) and sends a 17-byte binary `HELLO` (`0x01` + ticket) within 5 s. The server answers a 32-byte `WELCOME` (`0x81`, reconnect token, keep-for-resume milliseconds, nonzero 64-bit channel nonce) or a 2-byte `REJECT` (`0x82` + reason `0x01` to `0x07`). The stream is a Ghostty-format snapshot, then raw program output, with Rex APC messages `ESC _ rex1;<nonce>;<json> ESC \` (`resize`, `theme`, `child_exited`); a nonce mismatch means program output and must be ignored. A 25-byte `RESUME` (`0x02`, token, received byte count) continues within 60 s; the count must be exact. Data flows server to client only. |
| Input | `block.event` (`key`, `paste`, `mouse`, `wheel`, `focus` only; a paste payload is `{"text"}`), `client.key` (lets Lua bindings see the key first) and `com.superlogical.terminal.write` (`{"data"}`, returns `bytes_written`). `block.event`, `client.key` and the layout methods run one at a time in arrival order on a connection. Block methods and the rest run concurrently, so two writes need the first response before the second request. |
| Resize ownership | A terminal takes its size and colors from its owner. `session.own_block` (`mode` `take` or `request`) makes the calling client the owner, and the owner passes to the next claimant when it detaches or disconnects; a dropped owner gets the block back on resume unless it changed. `com.superlogical.terminal.resize` (`columns`, `rows`, optional cell pixels) applies at once only for the owner or when no client owns the block, otherwise when the caller becomes owner. `com.superlogical.terminal.size` reports `owner` and each client's requested size, and `block_owner_changed` is the event. Owning grants no other right. |
| Errors | `bad_request` 400, `not_found` 404, `method_not_found` 404, `session_not_found` 404, `conflict` 409, `not_supported` 400, `refused` 403, `client_unavailable` 409, `too_large` 413, `revision_too_low` 400, `timeout` 504, `internal` 500. Branch on `code`, then `status`. |
| Close codes | 1001 keepalive, 1002 protocol error, 1003 binary frame, 1007 invalid UTF-8, 1008 no common revision or event backlog, 1009 oversized message; data: 1013 reconnect required, 4000 block closed. |

## Method inventory (revision 31)

| Group | Methods |
| --- | --- |
| Session lifecycle and view | `session.create`, `destroy`, `list`, `move`, `view`, `set_label`, `help`, `list_clients`, `attach`, `attach_all`, `bootstrap`, `detach` |
| Windows, layers and layout | `session.new_window`, `close_window`, `focus_window`, `focus_next_window`, `focus_previous_window`, `move_window`, `set_window_label`, `transfer_window`, `new_split`, `resize_pane`, `swap_blocks`, `move_block`, `zoom_block`, `new_layer`, `close_layer`, `float_block`, `raise_layer`, `lower_layer`, `resize_layer`, `set_layer_state` |
| Blocks and focus | `session.new_block`, `describe_block`, `list_blocks`, `detach_block`, `set_block_label`, `focus_block`, `focus_direction`, `focus_next_pane`, `focus_previous_pane`, `own_block`, `disown_block`, `block.close`, `block.event`, `block.method`, `block_creator.list`, `focus_history.reverse` |
| Streaming | `data.connect` |
| Clients and lookup | `client.list`, `inspect`, `key`, `keymap`, `action`, `perform`, `reply`, `set_label`, `set_script`, `undo_close`, `target.resolve`, `target.complete` |
| Server and hosts | `server.version`, `status`, `whoami`, `stop`, `config_reload`, `pairing.open`, `close`, `confirm`, `reject`, `remove`, `tailscale.enable`, `disable`, `login`, `logout`, `rename`, `apple.grant_file_access`, `apple.privacy_status`, `hosts.list`, `put`, `remove`, `help.all` |

Block creators: `com.superlogical.terminal` (flavor `.shell`, 20 methods: `format`, `blob_read`, `write`, `resize`, `size`, `title`, `pwd`, `process`, `modes`, `ports`, `program_status`, `program_resume_records`, `clipboard_read`, `list_dir`, `upload_begin`, `download_begin`, `clear`, `reset`, `set_theme`, `input_mode`), `com.superlogical.onboarding` (2) and `com.superlogical.tunnel` (1). Several of these methods mutate state or reach other machines (`server.stop`, `pairing.*`, `tailscale.*`, `hosts.put`, `upload_begin`, `download_begin`, `write`); a lazysh integration must allow-list the read methods it needs rather than expose the whole table.

## Desktop client scope

**Documented by the vendor**, read on 2026-12-23; neither client was run.

| Source | What it says about Rex |
| --- | --- |
| [Moshi Desktop page](https://getmoshi.app/desktop) | Native apps for macOS, Windows and Linux. Its multiplexer note reads "Herdr or tmux, or Rex on a Mac"; the getting-started and FAQ text name only tmux and Herdr sessions. |
| [Moshi Desktop install guide](https://getmoshi.app/docs/install-desktop) | Lists the same three native apps and a browser UI served by `moshi-hook`. |
| [Moshi Rex page](https://getmoshi.app/docs/rex) | Covers the phone and the web app (`moshi-hook` 0.4.39 or newer) on macOS and Linux hosts. No native Windows hosts. It makes no native desktop app claim. |

The only native desktop promise found is Rex on a Mac. No source promises Rex in the Windows or Linux desktop apps, or on a Linux host from any native desktop app. Desktop Rex support is therefore not a release blocker; recheck these pages before claiming parity.

## What this does not establish

- The discovery run above exercised no session, block, stream or input path. The attach test does (control and data framing, tickets, exact-block input, resize ownership); data resume and control reconnect remain documented by the server, not observed. Hook and approval binding uses `com.superlogical.terminal.process`; on 2026-12-30 the pinned server was observed to remove the `TMUX*` and `ZELLIJ*` variables from a block, to pass `HERDR_*` and `LAZYSH_TERMINAL` through, and to set `REX_BLOCK`.
- Behavior over SSH, Tailscale, pairing or `--allow-anonymous` listeners, and over Android or desktop clients, was not tested. Native desktop clients are covered from documentation only (see above).
- Host IDs and process IDs in captured output were from a throwaway server and are omitted.
- The server accepts the `ssh://` form only through the vendor CLI. lazysh runs its companion on the host, which connects to the Unix socket there.
