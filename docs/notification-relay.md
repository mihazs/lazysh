# Self-hosted webhook relay

`lazysh-notifications` is an optional Rust service for one account and one fixed HTTPS destination: an authenticated webhook by default, an explicitly selected Gotify application, or an [Apprise API](#deliver-through-apprise) stateful key that fans out to Telegram, Discord, Slack, Matrix, email, Pushover, ntfy and the other services Apprise supports. It is **disabled by default**. This foundation does not register mobile devices, send APNs/FCM messages, install agent hooks, or make suspended native apps reachable. Existing local notifications and native registration remain separate.

The separate [encrypted Web Push server mode](web-push-server.md) supports explicit Google/FOSS Android UnifiedPush enrollment and separately consented bound-event display. The webhook mode below remains unchanged; see [Android setup](push-registration.md#firebase-free-android-setup) for the distributor and relay steps.

## Run a private relay

Build with `bunx moon run notification-service:build`. Run on a supported local Unix filesystem. Keep the state directory and all capability/configuration files owner-only. The listener is loopback HTTP only; place it behind your own HTTPS reverse proxy, preserving Authorization and limiting request bodies. Do not expose its HTTP port publicly. No deployment or external endpoint is configured automatically.

Create a private configuration directory, then generate **different** admin and destination capabilities into explicit new paths:

```sh
chmod 700 /private/relay-config
lazysh-notifications keygen --output /private/relay-config/admin
lazysh-notifications keygen --output /private/relay-config/destination-key
```

`keygen` prints only `{"created":true}` and never overwrites a file. Provision the destination key at your owned receiver separately. Store the exact HTTPS destination URL in an owner-only `destination-url` file; URL path segments can contain secrets, so the URL is never a command argument or log field. URLs reject userinfo, query, fragments, controls and backslashes. No redirects or environment HTTP proxies are followed. The receiver must validate its Bearer capability and deduplicate the stable `Idempotency-Key` before triggering an effect.

```sh
lazysh-notifications serve --data-dir /private/relay-state \
  --admin-file /private/relay-config/admin \
  --destination-file /private/relay-config/destination-url \
  --destination-token-file /private/relay-config/destination-key
```

The default listener is `127.0.0.1:7350`. The database uses the shared checked namespace, local-filesystem admission, private regular-file checks, a lifetime OS lock and FULL synchronous transactions. A second service or offline configuration command cannot mutate that directory while the service owns it. This is private plaintext metadata storage, not encryption against the owning OS account. Back up using SQLite's consistent backup mechanism; protect copies as carefully as the live state.

## Provision a source safely

Use the HTTPS origin you own. For a private-CA relay, source/admin client commands accept explicit `--relay-ca-file FILE`: an owner-only PEM certificate of at most 16 KiB. It adds a trusted certificate while preserving hostname/chain verification, redirect rejection and proxy isolation. Default system/WebPKI trust is unchanged. This option is rejected for `serve`, `configure-destination` and `keygen`; it does not change outbound destination trust. Never use a certificate you have not independently verified.

The admin capability is distinct from every source capability and the destination key.

```sh
lazysh-notifications source-create --origin https://relay.example \
  --admin-file /private/relay-config/admin --alias build-server \
  --output /private/relay-config/build-source
```

The command first reads the account ID, creates and fsyncs a private recovery envelope, then provisions its UUID, public alias and capability hash. Only the public source ID is printed. A lost POST response does not require a second source: run `source-resume` with the **same** origin, admin file and `--capability-file` path. Resume revalidates the private output namespace and syncs the existing envelope and its directory before provisioning, without rewriting its bytes. The server accepts only the same source UUID/hash/alias/account; conflicts and revoked IDs cannot be silently overwritten or revived. Copy the private source envelope to the intended publisher through your own secure channel. Never place capability contents in arguments, shell history or logs.

Explicitly enable the configured destination:

```sh
lazysh-notifications destination --origin https://relay.example \
  --admin-file /private/relay-config/admin --enable
lazysh-notifications publish --capability-file /private/relay-config/build-source \
  --event-id 12ee701a-a54e-47af-bbb2-54d7c7d8cb40 --state needs-attention
```

Reuse that event ID when retrying an unknown publish outcome. Valid states are `working`, `needs-attention` and `done`. Input contains no summary, project path, prompt, command, transcript or SSH credentials. Sources cannot choose their public alias per event. Duplicate `(source ID,event ID)` with the same kind returns the original receipt; a changed kind conflicts. The same event ID from another source has its own independent receipt.

`receipt --capability-file FILE --receipt-id UUID` reports only that source's result. `status --origin ORIGIN --admin-file FILE` reports account, enabled state and target generation. Omit `--enable` on `destination` to persistently disable. Use `source-revoke --origin ORIGIN --admin-file FILE --source-id UUID` to revoke one source. Revocation also prevents later source provisioning retries from reviving it.

## Deliver through Gotify without Firebase

Gotify delivery uses your Gotify server and the official Gotify client. It is a
separate destination from lazysh's encrypted UnifiedPush/ntfy enrollment; it does
not make Gotify a lazysh-native push receiver or automatically open a session.
[Gotify-UP is deprecated and does not support the current UnifiedPush protocol](https://unifiedpush.org/users/distributors/gotify/).

Create an application in your own Gotify server, following its
[message API documentation](https://gotify.net/docs/pushmsg). Save its application
token in a new owner-only regular file using your secret manager, rather than a
command argument or URL query. This is a Gotify-issued application token, not a
relay capability generated by `keygen`. Store the exact HTTPS message URL, such
as `https://push.example/message` (or a reverse-proxy prefix ending in `/message`),
in a separate owner-only URL file. Both files use the same private-file and
no-symlink checks as the relay's existing configuration. Tokens must be nonempty,
at most 512 printable ASCII bytes without spaces, and different from the relay
admin capability. TLS verification remains mandatory; redirects and environment
HTTP proxies remain disabled.

```sh
lazysh-notifications serve --data-dir /private/relay-state \
  --admin-file /private/relay-config/admin \
  --destination-format gotify \
  --destination-file /private/relay-config/gotify-url \
  --destination-token-file /private/relay-config/gotify-application-token
```

The destination starts disabled. Provision a dedicated source and explicitly
run the existing `destination --enable` command as described above. The worker
sends a JSON message with the fixed title `lazysh`, the provisioned public alias
and finite state only (`working`, `needs_attention` or `done`). Needs-attention
messages use priority 5; other states use priority 2. The Gotify application token
is sent only as `X-Gotify-Key`; no transcript, prompt, project path, SSH credential,
source capability or enrollment key is included in the message.

Agent hooks can feed the existing companion's normalized state transitions to
this source when its relay publisher is explicitly configured and running below.
A terminal or multiplexer integration can use its own dedicated source envelope
with `publish --capability-file FILE --event-id UUID --state done` (or `working`
and `needs-attention`). The caller must persist/reuse that event UUID after an
unknown result. No automatic shell, tmux, Herdr or Zellij event detector is
installed by selecting Gotify.

When changing an existing relay from webhook to Gotify, stop its process and use
`configure-destination` with the same four private-path arguments and explicit
`--destination-format gotify`, then restart and re-enable it. Destination identity
includes the format, so an ordinary restart with a different format fails closed
even if URL and token match. Administrative reconfiguration increments its
existing generation, disables delivery and cancels old pending work. Bound companion
configurations must explicitly adopt the new target generation before sending
new work; the existing source-capability authentication is unchanged.

The `native-linux-runtimes` CI job runs this path against the official Gotify 3.1.1
Linux release, pinned by its release asset digest. The case starts it on an owned
loopback TLS listener and checks that an invalid application token is rejected.
It then reads every finite relay state back from the server's own message API
(`tests::gotify_server::real_gotify_server_stores_all_finite_relay_states_over_verified_tls`).

Gotify HTTP success means server acceptance, not Android display. The relay keeps
its existing bounded retries, but Gotify's API does not promise to deduplicate
`Idempotency-Key`, so a lost response can produce duplicate notifications. Stop,
revocation or reconfiguration cannot recall an already accepted message. Actual
Gotify server/client, Android background and physical-device delivery acceptance
remain separate checks; the official Android app's own lane is described in
[Official Gotify Android acceptance](gotify-acceptance.md).

### Receive Gotify events on the desktop app

The desktop app can show a notification for the relay's Gotify events when it is not connected to the agent's host. It is off until you connect, and it reuses the Gotify destination above unchanged. It is the desktop counterpart of the Android receiver. It reads Gotify here and [ntfy](#receive-ntfy-events-on-the-desktop-app) below; the encrypted bound-event envelope is not received on the desktop (#1810 records why).

1. Use a **dedicated Gotify user** for the relay. A Gotify client token is not read-only: it authorizes the Gotify API for its whole user, including every message, so a token for your everyday account is far more access than lazysh needs.
2. In that Gotify user's web UI, create a **client** named for this computer and copy its token. The relay keeps using its separate application token.
3. In lazysh open **Preferences, Notifications** (the remote push settings) and, under **Remote notifications on this computer**, keep **Server** on Gotify, enter your Gotify HTTPS address (a reverse-proxy path prefix is kept) and the client token, then **Connect**. lazysh asks the system for notification permission, makes one request to check the token and saves it in the operating system's credential store. The address and the on/off switch are saved separately and hold no secret.

While the app runs and the receiver is on, it reads `GET /message?limit=20` every 15 seconds. After 401 or 403 it stops and shows a message instead of retrying; other failures back off to four minutes and recover on their own. The first reading after connecting or starting the app is only a baseline, so messages that were already there are never replayed and nothing sent while the app was closed is shown. If the server's ids go backwards, for example after restoring its database, the receiver starts a new baseline.

Only the relay's own needs-attention event is accepted: title `lazysh`, priority 5 and a message of exactly `<alias>: needs_attention`, where the alias is one to 64 letters, digits, spaces, `_`, `-` or `.`. Anything else, such as a working or done state, extra text, control characters or another title, is ignored. The event must also be at most 300 seconds old and at most 60 seconds in the future. Ages use the Gotify server's own clock (its `Date` header against the message date), so a wrong clock on the desktop does not drop events, and a message that reached the server late is not shown after it expired.

The notification follows the Android disclosure rule. Its text is fixed, **lazysh · Needs you** and **An agent needs your attention.**; the alias, state text, server date and Gotify message id never reach it. Several events found in one reading show one notification. It carries the existing **Open session** action when system notifications are enabled in the inbox. The event names no host or session, so the action cannot open one; it only brings lazysh forward.

**Pause** stops all requests and keeps the saved token, so **Resume** needs no new entry. **Remove from this computer** stops the receiver and deletes the token and address here. That does not revoke the token on the server: delete the client in Gotify too. With the client deleted at the server, the next reading is rejected (401) and the receiver stops. The same applies when Gotify is restored from a backup that lacks the client. A start, resume or save that was still running when you paused or removed does nothing afterwards: it starts no polling and writes no settings or token, and when two requests overlap the newer one wins.

Limits:

- Only while lazysh is running; there is no tray icon, autostart or background service, so a closed app receives nothing.
- A latency of up to 15 seconds, a polling interval, not a push subscription. There is no WebSocket and no new dependency for one.
- The server must use HTTPS with a certificate that the bundled public roots trust. A private certificate authority, a self-signed certificate, an HTTP address and an HTTP proxy are not supported; the connection ignores proxy environment variables, as the relay does.
- Gotify reports acceptance by its server, not display; the desktop's notification service can still drop an alert (the system's Do Not Disturb, for example).
- A shared Gotify client token lets any program running as your account read it from the credential store. Treat it as a secret of that account.

Verification: `tests::gotify_server::real_gotify_server_stores_all_finite_relay_states_over_verified_tls` also runs this receiver. It starts the pinned official Gotify 3.1.1 server, connects the receiver (a baseline), has the relay publish working, needs-attention and done events, and checks that the receiver reports exactly one event and no repeat, then deletes the client at the server and checks that the next reading is rejected. The `lazysh-notification-client` tests cover the closed schema, content limits, the expiry window, clock handling, baseline and replay rules, finite error classes and that a dropped watcher sends nothing; the app's tests cover one alert per new event and that a paused or rejected receiver contacts nothing, over a verified-TLS Gotify stand-in. The [owned Linux desktop GUI case](gotify-acceptance.md#desktop-receiver) also exercises the real relay, Gotify and Desktop Notifications path, including credential save, pause, resume and removal. Windows and macOS have not run it.

## Deliver through Apprise

Apprise delivery uses your own [Apprise API server](https://github.com/caronc/apprise-api)
(`caronc/apprise-api`, published on Docker Hub as `caronc/apprise`), not the Python
library, so the relay needs no Python runtime. The Apprise server stores the downstream
service URLs and their secrets under a **stateful configuration key**; the relay only
knows the one `/notify/<KEY>` endpoint and never sees a Telegram, Discord, Slack or
email credential.

Run the Apprise API server on a private network and save a configuration under a key
(1–128 letters, digits, `_` or `-`), following its
[stateful configuration documentation](https://github.com/caronc/apprise-api#persistent-stateful-storage-solution).
Tags written as `tag=URL` in that configuration let the relay select a subset:

```sh
docker run --detach --name apprise --publish 127.0.0.1:8000:8000 \
  --volume /private/apprise-config:/config caronc/apprise:2.0.2
curl --fail -H 'Content-Type: application/json' http://127.0.0.1:8000/add/lazysh-alerts \
  --data '{"format":"text","config":"phone=tgram://BOT_TOKEN/CHAT_ID\nteam=slack://TOKEN_A/TOKEN_B/TOKEN_C"}'
```

Apprise API accepts **unauthenticated** requests by default, and the relay does not use
its optional Basic Auth. Put it behind your own HTTPS reverse proxy that checks a
Bearer token, and do not expose port 8000. For example, with nginx:

```nginx
location /apprise/notify/ {
    if ($http_authorization != "Bearer REPLACE_WITH_PROXY_TOKEN") { return 401; }
    proxy_set_header Authorization "";
    proxy_pass http://127.0.0.1:8000/notify/;
}
```

Store the exact HTTPS endpoint, such as `https://alerts.example/apprise/notify/lazysh-alerts`,
in an owner-only URL file, and the proxy token in another owner-only file. The URL rules
are the relay's usual ones (HTTPS only; no userinfo, query, fragment, controls or
backslashes), and the path must end in `/notify/<KEY>` with no trailing slash. The token
must be nonempty, at most 512 printable ASCII bytes without spaces, and different from the
admin capability. Both files get the private-file and no-symlink checks used for Gotify.
TLS verification stays mandatory; redirects and environment HTTP proxies stay disabled.

```sh
lazysh-notifications serve --data-dir /private/relay-state \
  --admin-file /private/relay-config/admin \
  --destination-format apprise \
  --destination-file /private/relay-config/apprise-url \
  --destination-token-file /private/relay-config/apprise-proxy-token \
  --apprise-tag phone
```

The token is sent as `Authorization: Bearer` for your proxy to check. Without a token
file, `serve` and `configure-destination` refuse to start unless you pass
`--destination-unauthenticated`, which acknowledges that anyone who can reach the
endpoint can send through your key. `--apprise-tag TAG` (1–64 letters, digits, `_` or
`-`) is repeatable up to eight times; the relay sends the sorted set comma-joined, which
Apprise treats as "any of these tags". Without a tag, Apprise applies its default
selection for the key.

The destination starts disabled; provision a source and run `destination --enable` as
above. Each event is a JSON `POST` with only these fields:

| State | `title` | `body` | `type` |
| --- | --- | --- | --- |
| `working` | `lazysh · <alias>` | `An agent is working.` | `info` |
| `needs-attention` | `lazysh · <alias>` | `An agent needs your attention.` | `warning` |
| `done` | `lazysh · <alias>` | `An agent finished.` | `success` |

`format` is always `text`, and `tag` is present only when you configured tags. The
fixed English sentences carry no prompt, project path, command, transcript, SSH
credential or source capability. The stable receipt ID is still sent as
`Idempotency-Key`; Apprise ignores it, so the relay's receipts and the bounded retry
[retry rules](reference/notification-relay.md#delivery-and-revocation-boundary) are what prevent repeated delivery.

Receipts finish in a closed set of states. HTTP 200 is `accepted`. HTTP 424, which
Apprise returns when one or more downstream services failed, is `partial` and is not
retried, so a broken downstream service cannot start a retry storm. Other non-200
answers, including 401 from your proxy and 404 for an unknown key, are `rejected`
without a retry. HTTP 408, 429, 5xx, timeouts and connection failures use the relay's
three-attempt retry and then `failed_unknown`. Like every admitted request, `partial`
and `rejected` keep `mayHaveReachedDestination` true. The host companion's bound
publisher accepts `partial` and `rejected` receipts, so a `relay run` that republishes
an event after a lost acknowledgement records the original receipt instead of retrying.

Destination identity is `apprise`, the endpoint, the token digest and the sorted tag
set. Changing the format, URL, token or tags needs `configure-destination` with the
same arguments as `serve`, which starts a new target generation, disables delivery and
cancels old pending work, exactly as for Gotify. Webhook and Gotify identities are
unchanged.

**Stateless mode is not supported.** Apprise's stateless `/notify` route takes the
downstream service URLs in each request, which would put every downstream secret into
lazysh's files. Use a stateful key instead.

### Receive ntfy events on the desktop app

The desktop app can also read your own [ntfy](https://ntfy.sh) server, so an Apprise key that fans out to an `ntfy://` or `ntfys://` service reaches the desktop when it is not connected to the agent's host. It is the same opt-in receiver as the Gotify one above, with the same notification, pause and removal, and it is off until you connect.

1. In the Apprise stateful configuration, add the ntfy service under the tag you give the relay, for example `phone=ntfys://ntfy.example.com/lazysh-alerts`. Use a long, random topic name, and keep the Apprise server and the relay as described above.
2. In ntfy, create a **dedicated user** for the desktop with **read-only** access to that one topic and an access token (`ntfy user add`, `ntfy access USER TOPIC read-only`, `ntfy token add USER`). Tighter than a Gotify client token, this token can read only that topic: another topic, or no token on a server that denies anonymous access, is refused with 403, and a wrong or removed token with 401.
3. In lazysh open **Preferences, Notifications**, under **Remote notifications on this computer** choose **Server: ntfy**, enter the HTTPS address (a reverse-proxy path prefix is kept), the topic and the access token, then **Connect**. The token may be left empty only for a topic that needs none, which then relies on its name being hard to guess. lazysh asks the system for notification permission, makes one request to check the access and saves the topic and token in the operating system's credential store. The address, the server kind and the on/off switch are saved separately and hold no secret.

While the app runs and the receiver is on, it reads `GET /<topic>/json?poll=1&since=300s` every 15 seconds. This is a polling interval, not a long-lived subscription: a stream would need a connection supervisor and a background mode that the app does not have, and the same interval and failure handling as Gotify apply (a 401 or 403 stops it and shows a message; other failures back off to four minutes and recover). The first reading is only a baseline, so messages already on the topic are never replayed and nothing sent while the app was closed is shown.

The receiver accepts the relay's Apprise attention, host restart and multiplexer failure events: ntfy event `message` for the configured topic, title `lazysh · <alias>` with the public alias as for Gotify, and one of the fixed messages `An agent needs your attention.`, `A host restarted.`, or `A terminal multiplexer stopped unexpectedly.`. Working and done states, any other title or text, another topic and control characters are ignored. The message must also be at most 300 seconds old and at most 60 seconds in the future by ntfy's own clock (its `Date` header against the message `time`). ntfy ids are random, so each reading remembers the ids it just saw and shows one only if it was not in the reading before. The notification text is the fixed one of the Gotify receiver; no alias, text or id reaches it.

**Pause**, **Resume** and **Remove from this computer** work as for Gotify; removal also deletes the topic. Delete the token at the ntfy server (`ntfy token remove USER TOKEN`) to revoke it there, after which the next reading is rejected (401) and the receiver stops.

### Receive the relay's encrypted Web Push events on the desktop app

The relay's encrypted Web Push mode (`bound-v2`, delivered to ntfy as UnifiedPush) encrypts every event to one device's own subscription key pair, so a plain ntfy reader cannot open it. The relay enrolls two devices (the phone and a second one), and the desktop app can be that second device, with the phone still receiving. It is the same opt-in, off-by-default receiver, notification, pause and removal as above.

1. On the relay, start a second-device enrollment ([Provision the private enrollment](web-push-server.md#provision-the-private-enrollment): `push-enrollment` with the `add-device` endpoint) and take its single-use capability (64 hexadecimal characters, valid for ten minutes).
2. Choose a long, random topic on your own ntfy server. The relay publishes to `https://<ntfy>/<topic>?up=1` without a token, so the server must let the relay (anonymous writes, or the relay's own network) publish to that topic. The desktop reads it with an optional read-only access token as above.
3. In lazysh open **Preferences, Notifications**, under **Remote notifications on this computer** choose **Server: Encrypted Web Push (second device of the relay)**, enter the ntfy address, the topic, the optional access token, the relay's HTTPS address and the capability, then **Connect**. The app generates its own P-256 key pair and auth secret, subscribes them with the relay, waits up to 30 seconds for the relay's encrypted confirmation on the topic and confirms it. The capability is spent and never kept. The key pair and the relay's device credential are saved in the operating system's credential store; the ntfy address, the relay address and the slot's device id and generation are saved separately and hold no secret.

The app then reads the topic like the ntfy receiver (every 15 seconds, the first reading only a baseline), decrypts each payload with its own key and accepts only a closed schema-v2 envelope for this device and generation, issued at most 60 seconds in the future and not past its expiry (at most 300 seconds), with a receipt id it has not accepted before. It rejects an event for another device, a stale generation, a replayed receipt, an expired or future-dated one and anything it cannot decrypt, and shows the same fixed notification for the needs-attention kind; no alias, id or other content reaches it. Replay state is kept in memory only: after a restart the first reading is a baseline again, so an event that arrived while the app was closed is not shown and nothing is ever shown twice.

**Pause** and **Resume** stop and restart every request and keep the device enrolled, so the relay keeps delivering to the topic meanwhile. **Remove from this computer** stops the receiver, revokes this device at the relay (the phone is untouched) and deletes the keys and addresses. If the relay cannot be reached the removal still happens and the status asks you to revoke the device on the relay. Starting a new enrollment needs a new capability, and a second slot taken by another device is refused (`conflict`).

Verification: the `lazysh-notification-client` tests run the enrollment against the real relay routes beside a phone slot and cover the RFC 8291 example message and every rejection above; the app's tests cover the stored state, one alert per new encrypted event for the right slot and that a paused receiver contacts nothing over a verified-TLS ntfy stand-in. `tests::ntfy_server::real_ntfy_server_carries_the_relays_encrypted_event_to_the_desktop_and_the_phone_slot` (native-linux-runtimes) runs the same enrollment against the pinned official ntfy 2.38.0 server on an owned TLS loopback listener: the desktop enrolls, the relay's `bound-v2` event is delivered to the real topic as a UnifiedPush POST (`?up=1`, which ntfy serves as a base64 message), the desktop reads and opens it exactly once, and the phone slot still receives it. The relay pins one push origin, so the case's test sink forwards the desktop slot's pushes to the real topic; the relay does not post to ntfy directly there. The interface and the credential-store save are exercised on the real Linux window by `apps/client/native-e2e/webpush.spec.ts` (native-linux; #5239): it enrolls from the settings screen against an owned test-support relay and the same pinned ntfy (behind the case's TLS front, which the relay posts to directly), checks the one Secret Service item, kills and relaunches the application, expects the saved device to show the next event, then removes it and checks that the item is gone and that the relay accepts a new add-device capability, which it refuses while the slot is held. It uses the `gotify-tls-acceptance` build, so it does not cover the published build's public web-PKI roots, and Windows and macOS are not exercised.

Limits: the same as for Gotify (only while lazysh runs, up to 15 seconds of latency, public-CA HTTPS only, no proxy), and ntfy reports acceptance by its server, not display. A token kept in the credential store is readable by any program running as your account.

Verification: `tests::ntfy_server::real_ntfy_server_serves_the_desktop_receiver_a_scoped_token_over_verified_tls` starts the pinned official ntfy 2.38.0 server on an owned TLS loopback listener with an owned user database, publishes events in the exact shape that Apprise 2.0.2 delivers, and checks the baseline, that exactly the needs-attention event is read once, that a token for another topic, no token and a wrong token are refused, and that removing the token at the server stops the receiver. The Apprise-to-ntfy hop was checked by hand against the pinned official Apprise API image (the relay's own payload delivered to a real ntfy topic arrives as title `lazysh · <alias>` and the fixed message, plus an icon URL that the receiver ignores); that hop is not a CI case. The `lazysh-notification-client` tests cover the closed schema, the expiry window, clock handling, baseline and replay rules and finite error classes, and the app's tests cover one alert per new event over a verified-TLS ntfy stand-in. The real **Desktop Notifications** path, the credential-store save and the interface on the real window remain unexercised, as does Windows and macOS.

## Emit terminal, tmux, Herdr and agent events

The existing `lazysh-notifications publish` command is the authenticated emitter;
no new event kind is needed. Install that CLI on the emitting host (build the
notification-service package if it is not installed), provision a separate source
capability for each integration with the `source-create` procedure above, and
explicitly enable its destination. The Android app alone does not install this
host CLI. Public aliases should be generic, such as `Terminal` or `Agent`; never
use a project path, host address or prompt as an alias.

For explicit shell/multiplexer callbacks, save this small operator-owned script
as `/private/hooks/publish-event`, mode0700. Replace the CLI/source paths with
your installed executable and provisioned private capability. Create the
owner-only `/private/relay-events` directory first. It records the fixed event ID
and state before networking so an unknown result can be retried with exactly the
same pair; it is an example emitter, not an automatic retry daemon or archive.

```sh
#!/bin/sh
umask 077
case "$1" in working|needs-attention|done) state=$1 ;; *) exit 2 ;; esac
event_id=$(uuidgen) || exit 1
record=$(mktemp /private/relay-events/event.XXXXXX) || exit 1
printf '%s %s\n' "$event_id" "$state" > "$record" || exit 1
exec /opt/lazysh/bin/lazysh-notifications publish \
  --capability-file /private/relay-config/terminal-source \
  --event-id "$event_id" --state "$state"
```

This needs the host's `uuidgen` and `mktemp` tools. Keep the record after an
unknown result; retry the CLI with its saved UUID/state, not by rerunning the
script and generating a new event. Inspect the returned relay receipt before
manually retiring records. Only the finite state/public alias reaches the
notification destination; the script does not send command arguments or output.

Terminal command completion, in any ordinary shell (including a tmux/Herdr or
Zellij pane), can explicitly invoke it after the command:

```sh
your-command
result=$?
state=done
test "$result" -eq 0 || state=needs-attention
/private/hooks/publish-event "$state"
```

For tmux, append an explicit notification hook rather than replacing existing
hooks. These use its supported [event hooks](https://github.com/tmux/tmux/wiki/Events):

```sh
tmux set-hook -ag alert-bell 'run-shell -b "/private/hooks/publish-event needs-attention"'
tmux set-hook -ag pane-exited 'run-shell -b "/private/hooks/publish-event done"'
```

`pane-exited` means a pane process exited and was removed; use `pane-died`
instead for panes retained by `remain-on-exit`. Neither event means an individual
interactive shell command finished. Use the completion wrapper for that case.
Do not interpolate pane titles, current directories, terminal output or agent
text into these shell commands.

For Herdr, use the same wrapper in an existing pane, or explicitly run it with
the installed CLI's existing `pane run` command, choosing your real session and
pane identifiers:

```sh
herdr --session work pane run w1:p1 'your-command; result=$?; state=done; test "$result" -eq 0 || state=needs-attention; /private/hooks/publish-event "$state"'
```

This reports that selected command's completion; it does not observe every Herdr
pane, infer an agent's attention from terminal text, or mirror Herdr's local
notification banners. For actual agent attention/done transitions, install the
[managed provider hooks](agent-hooks.md) with their preview/status/expected-plan
consent flow, then configure the companion publisher below. For example, use
`lazysh-agent hooks preview --agent codex`, inspect
`hooks status --agent codex --profile-root /home/user/.codex`, and install using
that status's exact `installPlan`. Configuring the relay does not install hooks.
An enabled binding starts its sender automatically. The same
source paths work with the encrypted ntfy destination, the external Gotify
client or an Apprise key; no destination selection installs these callbacks automatically.

## Opt in the host companion

The companion can durably admit its **new normalized state transitions** to this relay. This is a separate, default-off preference; enabling inbox monitoring or installing lifecycle hooks does not enable publishing. Provision a dedicated private source envelope first, then explicitly configure the companion on its host:

```sh
lazysh-agent relay status
lazysh-agent relay configure --expected-revision 0 --enable \
  --capability-file /private/relay-config/build-source
```

Use the current local `revision` from `relay status` for every configure or disable. A private-CA relay also requires explicit `--relay-ca-file FILE` on configure. Omit `--enable` to save a verified binding without enabling admission. Enable rejects a remotely disabled destination. Configure probes and atomically pins the relay account, source, target generation, origin and exact private capability/CA bytes; it does not send old events. The credential files remain owner-only and must remain at their checked paths. Even a whitespace-only file change invalidates the captured binding; explicitly configure again after any intended identity or trust-file change.

Ordinary `ingest` writes to the local database and starts the configured sender if needed. In the same SQLite transaction as the local state update, an enabled companion queues a random stable event UUID only when the normalized state changes to `working`, `needs_attention` or `done`. Repeated state observations do not enqueue another event. It never uploads the session ID, agent label, pane ID, prompt, transcript, command, project directory or host address. The relay supplies the independently provisioned public alias. A known full local outbox preserves the local update and increments the durable `capacityFailures` counter; unexpected SQL/disk errors roll back the whole ingest rather than claiming a capacity rejection.

Two opt-in host switches can keep an event out of this queue: one for agents that another agent started and one for an unlocked host desktop. The event is still stored locally. Both are off by default; see [notification policy](reference/companion-settings.md#notification-policy-nested-agents-and-an-unlocked-desktop).

**Flush is explicit.** Enabling a binding starts the sender in a detached process. Later agent reports and snapshots restart it if it has exited. The sender is revision-pinned and shares the same single-owner lock as a manual flush. Set `LAZYSH_RELAY_AUTOSTART=0` when an operator-owned supervisor manages the sender. On Linux, opt in to the systemd user service below to start the pinned sender when its user manager starts. Flush owns one persistent private `relay-publisher.lock`, takes at most eight jobs, and stops admitting requests at the selected 1–30 second dispatch deadline. Existing SQLite admission retains its separate three-second shared budget; filesystem/OS work is not a hard real-time promise. A concurrent flush fails busy. The drain guard spans each admitted POST and its synchronous local finalization, including interruption; no detached local writer can complete after releasing that ownership.

The dedicated `/v1/bound-events` protocol requires the original account/source/target generation both for new admission and matching-receipt reconciliation. An older relay that lacks this route fails closed; the companion never falls back to the manual `/v1/events` endpoint. A lost response may retry only the same UUID and original binding. `relayRecorded` means the relay recorded a matching receipt, **not** that the destination accepted it. The companion retains receipt IDs in its private local database; its CLI exposes aggregate local status rather than a receipt list or a remote delivery-status probe. JSON flush reports include retry/blocked counts, a finite `lastFailure` class and a stop reason; `limit` reports exhausted dispatch slots; `drained` means no job was due at the last claim, so future retries can still remain. Successful process completion alone does not mean delivery. Status counts are local and make no remote probe.

Host lifecycle producers use the separately authenticated `/v1/bound-host-events` capability and admission route. The status binds account, source and target generation and advertises whether the configured destination supports host events. Old relays return unsupported. Legacy and bound-v2 Web Push targets decline host events, while bound-v3 Web Push and HTTP destinations accept the finite `host_restarted` and `multiplexer_failed` kinds. The existing agent-event route and its status remain unchanged.

On Linux, the companion records the first kernel boot identity it observes through a Snapshot request for the enabled relay configuration. A later Snapshot on a different boot of the same Linux installation queues one restart alert with the original relay binding. A different installation establishes a fresh baseline. Systems that cannot provide valid boot and installation evidence skip restart detection. An ordinary reconnect during the same boot does not queue an alert. Changing the relay configuration starts a fresh baseline. The raw boot and installation identities stay on the host. A relay that declines host events continues to receive its supported agent events.

A client that verified an unexpected multiplexer server exit or a confirmed transport failure reports it with `lazysh-agent relay report-multiplexer-failure --event-id <uuid>`. The UUID is chosen by the client and is the relay event identity, so a retry or a second display of the same failure queues one `multiplexer_failed` alert. The command queues nothing while relay delivery is off, rejects a nil, non-canonical or already-used UUID of another event kind, and wakes the sender like an agent report. The alert carries no agent, session or pane. The app calls it when the control client of a tmux terminal attached over SSH or Mosh reads tmux's own `%exit server exited unexpectedly` outside command output (the same words in captured pane text are ignored), through the SSH connection that outlives the server and with one UUID per observation (at most three attempts, all with that UUID). Clean detaches, closing the tab, dropped connections, rmux and ET displays and ordinary reconnects are never reported by it. Android shows each host kind with its own generic text; a tap opens a connection of the host that sent it.


Local queued work expires after 24 hours, permits at most three persisted admitted attempts with a two-second retry delay, and retains at most 1,000 pending plus 100 terminal records. The local capacity-failure counter survives reconfiguration. Terminal counts cover only those retained records, not lifetime delivery totals. A crash, killed drain or expired request after admission has an unknown remote outcome, even if the local record is later cancelled or blocked. Deleting local terminal metadata does not revoke the relay's original receipt.

```sh
lazysh-agent relay disable --expected-revision 1
```

Disable persists and advances the local revision, cancelling all old pending rows without rewriting their original configuration. Re-enable requires another explicit configure with the new revision; old rows never become fresh work. Configuration/remote-generation changes also require explicit reconfiguration. Disable cannot recall a POST already admitted locally, a receipt already recorded by the relay or an effect already accepted by the destination. Revoke the source at the relay as well when its remote authority must end. Protect the companion's private plaintext database and its retained WAL/SHM metadata; use a consistent SQLite backup rather than copying only the main file.

## Explicit foreground sender

If an external supervisor owns the sender, configure and invoke the companion with `LAZYSH_RELAY_AUTOSTART=0`, then start the foreground process:

```sh
lazysh-agent relay run --expected-revision 1
```

Pass the current local revision from `relay status`. This command does **not** enable admission, install itself, change hooks, configure a scheduler, fork into the background or enroll a provider/device. Keep the process running yourself or explicitly manage it with your own supervisor. This foreground command can also be used by the opt-in Linux startup service below. Native mobile APNs/FCM delivery remains separate #14 work.

Run owns the existing private drain lock, one runtime and one cancellation handler throughout its lifetime, including idle periods. Other Run/flush invocations fail busy. Hooks continue their existing synchronous local transactions and never wait on this drain lock. Idle operation polls policy and due-work metadata once per second with short read-only queries, without reading capability/CA files, constructing TLS clients or probing the network. Expired and interrupted local rows are maintained without requiring credential files.

Every enabled start has a fixed **two-second startup quiet period**, including process recovery. Signals and local policy changes remain observable during this period. Before each actual claim, the sender freshly validates and compares the complete original private capability/CA binding; that exact captured client sends the claimed event. It never adopts replacement file contents, another account/source or another target generation. File changes during an already-admitted request cannot revoke it, but must fail validation before the next claim. Idle operation does not promise to detect every transient filesystem mutation.

The in-flight POST remains the same future across periodic policy checks: a tick never reconstructs or repeats it. After a transient transport/protocol/capacity failure, Run waits at least two seconds before **any** new admission, in addition to the persisted per-job delay. Existing three-attempt ceilings, 24-hour expiry and retention/capacity bounds remain unchanged. A stopped/restarted process keeps the original IDs and gets the same startup quiet period.

Disable or any reconfiguration stops the running sender; its pinned command cannot adopt the newer revision on restart. Permanent binding/auth/protocol rejection finalizes the current claimed row and exits nonzero, leaving other original work pending. While a blocked row remains for that revision, Run refuses even automatic restarts with `RelayOperatorActionRequired`. Inspect local status and take explicit operator action; an explicitly verified configure with the current revision creates a new revision and cancels old pending work. One-shot flush remains an explicit operator action with its existing behavior.

Ctrl-C/SIGTERM and policy changes cancel the request and synchronously attempt original-claim finalization before releasing drain ownership. Already-admitted remote effects remain uncertain; unexpected storage errors may leave a durable interrupted claim for recovery. Cancellation does not interrupt synchronous OS/filesystem operations or shorten the existing SQLite budgets. Networking keeps its existing three-second connect/ten-second request limits.

The command emits a bounded final JSON report only after owned networking/runtime/lock cleanup; it produces no periodic stdout stream that could block the dispatcher on an unread pipe. A normal cancelled/disabled/configuration-changed stop exits successfully with its explicit reason; invalid revision, permanent rejection and unexpected storage/runtime failures exit nonzero with a fixed safe error class. Use `relay status` separately for aggregate local pending/blocked/unknown counts while it runs. Neither process liveness nor `relayRecorded` establishes destination/device/human delivery.

### Linux systemd user startup

With an enabled relay binding, install its current revision into the current user's systemd manager:

```sh
lazysh-agent relay startup enable --expected-revision 1
lazysh-agent relay startup disable
```

Use the exact revision reported by `relay status`. The service starts the next time the user manager starts. It also starts before login on hosts where the operator already enabled user lingering. Installation leaves lingering and any current sender alone. Re-run enable with the new revision after replacing the binding. A stale or disabled binding cannot send through the installed service. Disable stops and removes the managed unit and leaves the relay binding and its queue intact.

## Delivery and revocation boundary

See [delivery and revocation boundary](reference/notification-relay.md#delivery-and-revocation-boundary) for details.

To change a destination, stop the service, run `configure-destination` with the same private-file arguments as `serve`, then restart and explicitly enable delivery. When receipt capacity is reached, export/archive and start a new explicitly provisioned account. Do not delete individual database rows to free space or reuse old identities.

## Verification and limits

See [verification and limits](reference/notification-relay.md#verification-and-limits) for details.
