# Free-software Web Push server foundation

The optional Rust notification service can use an encrypted Web Push destination instead of its existing webhook. Google and FOSS Android builds with UnifiedPush selected support explicit native enrollment and separately opted-in local event display. The server alone does not enable either. There is no lazysh subscription, paid account requirement, bundled hosting, or feature gate. You operate the relay and a compatible push service/distributor; infrastructure costs, availability and network access remain yours. Scoped owned-emulator ntfy challenge and event-display acceptance is recorded in [#810](https://github.com/mihazs/lazysh/issues/810); physical-device and signed-release runtime acceptance remain open.

## Configure an explicit destination policy

Use the existing private Unix storage and HTTPS reverse-proxy requirements in [notification-relay.md](notification-relay.md). Create an owner-only configuration directory. Generate distinct admin and enrollment capabilities with the existing `keygen` command. Keep their contents out of command arguments and logs.

Building this Rust service requires a C compiler, `pkg-config` and OpenSSL development headers/libraries for the production ECE encryption dependency (for example, `libssl-dev` on Debian/Ubuntu). Outbound HTTP still uses the existing reqwest/Rustls client; the Web Push library's HTTP-client features are disabled. This does not add OpenSSL or a Google push dependency to the Android application.

```sh
lazysh-notifications push-config-generate \
  --output /private/relay-config/push.json \
  --push-origin https://push.example:8443 \
  --address 192.0.2.10 --contact mailto:operator@example.invalid
lazysh-notifications serve-push --data-dir /private/relay-state \
  --admin-file /private/relay-config/admin \
  --push-config-file /private/relay-config/push.json
```

The example address is documentation-only: replace it with addresses you control and have verified independently. The private JSON file owns a generated P-256 VAPID key and stable primary device-slot UUID. It is created once without overwrite; only the public VAPID key is printed. Never publish or copy the file into an APK. A configuration accepts one exact HTTPS origin, including any nondefault port, and one to four explicitly approved IP addresses. Paths and opaque subscription queries remain device-specific; they never appear in status or error output.

The outbound client connects only to those fixed addresses, preserving the origin hostname and normal certificate/hostname verification. It follows neither HTTP redirects nor environment proxies. Literal-IP origins require exactly that same pinned IP. Private/loopback networks are allowed only through this explicit operator policy. No runtime DNS refresh, discovery or automatic pin replacement occurs. An address change requires stopping the service and deliberately reconfiguring it. Production has no custom-CA switch for the push service; the test certificate option exists only in Rust test-support builds.

To change mode, VAPID/slot identity, origin or pins, stop the service and use `configure-push` with the same arguments as `serve-push` except `--listen`. This preserves the existing admin identity, cancels old pending work, clears the previous device enrollment, advances the account target generation and leaves delivery disabled. Existing webhook `serve` and `configure-destination` behavior is unchanged. Neither mode falls back to the other.

## Enrollment and confirmation contract

### Opt-in bound event format

`push-config-generate --event-format bound-v2` creates a private target for the new
event format. The default remains `legacy`; existing private configurations omit
this optional field and retain their original serialization and identity. Unknown
format names reject. The format participates in target identity: changing it uses
the deliberate `configure-push` lifecycle above, cancels prior pending work and
requires fresh enrollment before the operator enables delivery. No old snapshot is
silently converted or sent to a new target.

The encrypted version-2 event contains exactly `schemaVersion:2`, `deviceId`,
`generation`, `receiptId`, `eventId`, `kind`, `alias`, `issuedAt` and `expiresAt`.
The device generation is the confirmed enrollment generation, not the relay's
separate account target generation. Timestamps are Unix seconds. The first network
admission freezes the original subscription/device binding and timestamps in the
existing private snapshot row; retries and restarts reuse them. Expiry is at most
300 seconds after that admission, further limited by the queued event's expiry.
Each transport TTL is limited to the remaining window at claim time. An expired snapshot admits
no new request; its terminal status retains the existing uncertain-delivery flag.
A clock preceding the captured issuance fails closed instead of refreshing it.
An already-admitted POST can complete later and cannot be retracted; a native
consumer must still enforce the absolute payload expiry when it receives it.

The optional `bound-v3` target adds canonical opaque `accountId` and `sourceId`
inside the authenticated encrypted event. These identifiers are frozen with the
device snapshot and checked against the stored event's source on every retry.
The relay does not negotiate a format with the receiver. Update the app to a
version-3-capable build before configuring `bound-v3`. Existing version-2
receivers reject unknown fields, so `bound-v2` remains available unchanged.
Changing formats follows the target reconfiguration process described above.

The clear/wire limits remain 2 KiB/4 KiB, with the original three-attempt ceiling.
Only the public alias and finite kind accompany the opaque identifiers;
no endpoint, key, prompt, transcript or host path enters the event. Legacy event,
webhook and encrypted enrollment-challenge formats are unchanged. Transport
acceptance does not establish native receipt or display. The current Android
receiver requires separate native display consent and bounded durable replay
admission. An owned ntfy emulator case exercised this delivery path; see [the verification boundary](unifiedpush-enrollment.md#verification-boundary-and-remaining-acceptance).

### Local Android notification consent

After private relay confirmation, **Review remote notification display** opens a
separate native confirmation dialog. Enrollment alone leaves display off. The
operator must configure `bound-v2` and explicitly enable server event delivery;
the app cannot enable the operator's destination. Google/APNs registration and
device-local inbox notifications are unaffected.

Only SDK-decrypted, closed schema-v2 messages up to 2 KiB are considered. The
current confirmed enrollment/connector/device generation must match, with a
canonical receipt/event identity, finite event kind and public ASCII alias.
Issuance cannot be in the future; expiry must be later than issuance, at most
300 seconds later, and still ahead of the receiving wall clock. No event body or
alias enters notification text or durable local replay state.

Consent is bound to the current subscription too. Endpoint rotation requires
renewed consent; unexpired receipt identities survive that consent renewal
for the same local enrollment/device generation. Direct Android Keystore AEAD
protects consent, a durable wall-clock high-water mark and up to 128 live receipt
records. Event IDs are validated but not globally deduplicated: different sources
may use the same event UUID, including the service-valid nil UUID. Receipt and
device identifiers still require canonical non-nil UUIDs. Only expired records
are pruned. Full storage, key/ciphertext failure or
an observed clock below the durable high-water mark fails closed. This detects
rollback relative to persisted observations, not every possible wall-clock change.
Changing clock back to a valid time does not clear replay history.

Durable admission happens before the notification call: process death can lose an
event between those steps. There is no exactly-once or automatic retry guarantee.
OS notification permission and the dedicated channel must permit posting. The
generic private notification uses one app-owned tag/ID; its immutable explicit
intent only launches lazysh. It cannot select a host/session or execute a command.
Turning display off cancels only that owned notification, retains replay history
and leaves relay enrollment intact. Registration pause also retires local display
consent. An already-posted or previously admitted side effect cannot be recalled
from other devices or infrastructure.

### Provision the private enrollment

Provision a new private enrollment capability, then install its hash through the authenticated admin client:

```sh
lazysh-notifications keygen --output /private/relay-config/enrollment
lazysh-notifications push-enrollment --origin https://relay.example \
  --admin-file /private/relay-config/admin \
  --capability-file /private/relay-config/enrollment
```

The capability expires after ten minutes. Transfer it over your own secure channel to the intended device. The desktop app enrolls its own device through these endpoints from **Preferences, Notifications** ([how](notification-relay.md#receive-the-relays-encrypted-web-push-events-on-the-desktop-app)); native Android enrollment UI/storage is a separate prerequisite; the endpoints below are a protocol contract, not an instruction to paste device secrets into a browser console. All endpoints require the relay's authenticated HTTPS origin and reject bodies above 4 KiB. Invalid metadata produces finite error classes, never reflected request values.

| Endpoint | Authorization | Request and result |
| --- | --- | --- |
| `POST /v1/admin/push/enrollment` | Admin Bearer | `{capability}` starts the empty slot, disables delivery and returns finite expiry/generation metadata. |
| `POST /v1/admin/push/reset` | Admin Bearer | A fresh `{capability}` replaces the primary device, advances its generation and cancels its pending work. Delivery remains enabled if another device is active. |
| `POST /v1/admin/push/add-device` | Admin Bearer | A fresh `{capability}` starts a second device enrollment for bound v2 or v3 events. At most two devices can be enrolled; a revoked second slot can be replaced with a new identity. |
| `POST /v1/push/bootstrap` | Enrollment Bearer | `{requestId, credential}` installs a device-generated, distinct 256-bit hexadecimal credential. An exact retry with the same request UUID/credential succeeds until enrollment expiry; a different request cannot consume it again. Returns device-slot UUID, generation, public VAPID key and confirmation state. |
| `POST /v1/push/subscription` | Device Bearer | `{requestId, endpoint, p256dh, auth}` stages the exact subscription and sends an encrypted challenge. Returns challenge ID and push-service acceptance, without the nonce or subscription. An exact retry of the pending request resends its original encrypted challenge until expiry. While a challenge the push service accepted stays unconfirmed, the relay also resends the same ciphertext about 2 and 7 seconds later, because a distributor may not be listening on a new endpoint yet. |
| `POST /v1/push/confirm` | Device Bearer | `{challengeId, nonce}` confirms the five-minute challenge received and decrypted by that subscription. It does not enable a disabled account; an already enabled account can deliver to the newly confirmed device. |
| `POST /v1/push/revoke` | Device Bearer | Idempotently removes that device’s subscription/challenge authority and cancels its pending deliveries. Delivery is disabled when no active device remains. |

UUIDs must be nonnil. Endpoint length is at most 1,000 bytes. The P-256 uncompressed public key and 16-byte auth secret use unpadded base64url, matching the UnifiedPush connector. Only a confirmed subscription permits the existing explicit `destination --enable` action. The administrator must provision source capabilities separately; enabling local inbox monitoring or registration never enables this service.

Changing the endpoint with the same public key/auth secret requires a fresh encrypted challenge. A changed key requires a new enrollment/device credential. Separate devices must use distinct public keys and auth secrets. Retained capability hashes prevent role reuse or revival of old credentials; there are at most 256 enrollment/device capabilities per account lifetime. Reaching that limit fails closed. Keep consistent backups private; there is no automatic archive/account migration in this slice.

The challenge envelope contains `schemaVersion:1`, `kind:"challenge"`, device ID, device generation, challenge ID and a random nonce. The server stores only the nonce hash and encrypted challenge, not a plaintext copy of the nonce. A nonce cannot confirm another challenge or an expired/revoked device. The clear event envelope contains only the existing receipt/event IDs, finite kind and administrator-provisioned public alias; it excludes transcripts, prompts, project paths and SSH credentials. The clear payload is capped at 2 KiB and encrypted wire at 4 KiB using `aes128gcm`; TTL is 300 seconds. VAPID audience binds the exact approved HTTPS origin, including its port.

## Delivery and ownership limits

**Upgrade and rollback:** Starting this relay upgrades the SQLite device schema even before a second device is enrolled. Older relay binaries do not understand multi-device state and must not open the upgraded database. Before upgrading, stop the relay and keep a private, consistent backup of its database and configuration. To roll back, stop the new relay and restore that backup; any relay state created after it was taken will be lost.

The existing finite outbox, three-attempt ceiling, retry delay, 24-hour event expiry, stable receipt identity and unknown-outcome semantics remain. The first event delivery admission privately snapshots each active device’s endpoint/key material. Previously admitted single-device events remain bound to their original device. Each target has its own three-attempt ceiling; a receipt is `accepted` when all targets are accepted and `partial` when at least one is accepted and another ends otherwise. Later confirmed endpoint rotation affects new admissions; it cannot silently redirect an already admitted retry. Encryption and VAPID headers are generated for each attempt against the original snapshot. The receiving implementation must deduplicate receipt IDs; Web Push acceptance alone does not establish exactly-once delivery.

Reset/revoke cancels that device’s pending work and removes its stored active/pending subscription snapshots; SQLite deletion is not secure erasure against the owning OS account or backups. The private database/configuration contains endpoint capabilities and keys needed for delivery. Protect it as carefully as the admin capability. Public status/receipts and fixed errors do not expose these values. There is no message-content logging or history endpoint.

An enrollment challenge POST admitted before reset/revoke may still reach the old endpoint, but its confirmation is then rejected. Likewise an event admitted before cancellation may already have reached the push service. No cancellation recalls remote effects. HTTP 2xx means only that the configured push service accepted the encrypted request. Owned ntfy emulator cases exercised authenticated enrollment, encrypted challenge routing and private generic event display with the Activity backgrounded and process alive. A later owned run also displayed an event sent with no app process in forced deep Doze ([how](unifiedpush-acceptance.md#delivery-without-an-app-process-in-doze-344)). Reboot and physical-device/vendor background behavior remain unverified. No APNs/FCM delivery is added.

## Protocol and implementation provenance

- [UnifiedPush Android protocol AND_3.1.0](https://unifiedpush.org/developers/spec/android/) defines registration keys and the 4,096-byte message limit; [developer guidance](https://unifiedpush.org/developers/intro/) recommends validating subscriptions with a challenge.
- [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) defines encrypted Web Push; [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) defines VAPID audience binding.
- Production uses Apache-2.0 `web-push` 0.11.0 without its HTTP-client features and its [supported VAPID claim override](https://docs.rs/web-push/0.11.0/web_push/struct.VapidSignatureBuilder.html#method.add_claim). Both inspected candidate libraries omit a nondefault port in their default audience; lazysh explicitly supplies the approved origin. The independently implemented MIT/Apache-2.0 `web-push-native` 0.5.0 is a development-only decryptor in native tests.

No real distributor or Android notification receipt is established by those sources or the private TLS fixture. Follow #344 for end-to-end acceptance.
