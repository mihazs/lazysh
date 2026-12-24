# Encrypted sync reference

## Independent data categories

- **Settings**: connection metadata and the validated terminal preference schema. It excludes host pins, saved passwords, private keys and passphrases. The current preference schema includes themes, fonts, toolbar/chords/snippets and gesture choices.
- **Credentials**: saved native-vault credentials bound to their host address, port, username, route, forwarding policy and verified fingerprint. Host metadata/pins needed to establish those identities are encrypted in this category. Enabling settings does not enable credential upload.

Each category has a separate age-encrypted resource. Disabling a category stops its fetch/upload operations; it does not delete an existing remote resource. Only the enrolled OS credential store holds the WebDAV password and recovery secret. Decrypted credential previews remain in native memory and expire after ten minutes; they are never returned to the webview. Intentional recovery-key display is the exception.

Biometric unlock is device-local and is excluded from both categories. New imported hosts start with it disabled; local enablement follows a device capability check. An existing local biometric policy is preserved. Export reads credentials through the source host's current native protection before stripping that policy from portable metadata; importing into an existing protected host must pass its current native authentication and never falls back to an unprotected write.

## Review, merge and conflict behavior

Preview fetches and authenticates a snapshot without changing local hosts or credentials. It lists the actual host identities, fingerprints, bastion routes and agent-forwarding policy that would be imported. Applying requires that the remote ETag and local host snapshot still match the reviewed version. A stale preview fails and must be fetched again.

Imports add new profiles. Existing profiles and saved credentials are preserved; conflicting identities are listed and skipped. Imported credentials never overwrite an existing vault item. After explicit fingerprint review, an authenticated credential snapshot can enroll a new host pin or fill an unknown pin on a profile first imported through settings. Enrollment fills only unknown pins for profiles sharing that address/port; an existing verified fingerprint is never replaced. A differing verified pin must be resolved locally before those credentials can be imported.

Uploads preserve profiles and credential records found only in the remote snapshot. Host-address, route, forwarding-policy and pin conflicts refuse the upload. Explicit settings upload uses the current local terminal preferences; preferences are not automatically applied in the background. Concurrent writes fail their HTTP precondition rather than silently winning. Known per-category revision counters reject older snapshots after a device has observed a newer version.

OS vault and host-file updates cannot be one transaction. If credential storage fails after profiles were added, the error says that metadata may have been imported. Existing credentials are preserved, and retrying starts with another review. Failed cleanup keeps the saved-credential marker so remaining partial vault data can be removed explicitly through **Forget credentials**. An item reported as already present is never deleted by a failed import. No compensating deletion removes user profiles.

Deleting a remote resource externally is detected as a changed baseline. The app does not silently recreate or erase it. Initializing an intentionally empty destination requires re-enrollment with the saved recovery secret, target review and an explicit upload; see [sync setup](../sync.md#configure-and-enroll-devices).

## Cryptography and checks

Snapshots use the standard age v1 **scrypt passphrase** format with a generated high-entropy recovery secret. This authenticates shared-secret possession as well as protecting confidentiality. Public-recipient age encryption alone would allow anyone knowing the public recipient to create a new ciphertext; it is deliberately not used to authorize imported host pins. Every enrolled recovery-secret holder can create snapshots; there is no claim of individual device authorship.

The scrypt work factor and accepted maximum are both `log2(N)=14` (approximately 16 MiB for the KDF). Security depends on the generated 256-bit secret, not on stretching a weak user password. Ciphertext/plaintext are bounded to 8 MiB, snapshots to 1000 profiles, and network calls to finite connection/request timeouts. HTTPS redirects are never followed, URLs cannot contain userinfo/query/fragment, and error messages omit response bodies and authentication data.

The maintained age 0.11.5 line provides the required standard format and current maintenance fixes without age 0.12's unused post-quantum dependency conflicting with the SSH stack's KEM version. reqwest 0.12 uses Rustls with web PKI roots; sync does not require Android platform-verifier JNI setup.

Cargo tests cover wrong keys, tampering, truncation, excessive KDF headers, category separation, secret-free previews, local revision conflicts, pin preservation, additive upload merging and a loopback HTTP fixture for GET/PUT conditional writes, redirects and body limits. `src-tauri/src/sync/webdav_round_trip.rs` also runs the production transport, crypto, baseline, rollback and merge code against `dav-server`, an independent RFC 4918 WebDAV server with strong ETags and `If-Match`/`If-None-Match`, behind an account gate that can revoke app passwords:

- **Enrollment and upload.** Two devices share a recovery secret and use their own app passwords. Stored resources hold no host names, preferences, pins or credentials in plaintext. A wrong secret or app password imports nothing, and enabling settings never creates the credentials resource.
- **Conflicts.** A stale baseline refuses the upload, a writer that passes that check but loses the race is stopped by `If-Match`, and a stale preview is refused without touching local hosts.
- **Rollback and deletion.** A device that saw a newer revision detects an older snapshot restored over it; a fresh device cannot. A remotely deleted resource is neither erased locally nor recreated, and a profile deleted locally is not deleted remotely.
- **Revocation.** A revoked app password refuses that device while others continue. After rotating to a fresh folder and secret, the old secret cannot decrypt new snapshots; a snapshot copied earlier still opens with it.

The loopback `http://` substitution exists only in test code; production endpoint validation always requires HTTPS.

A desktop case (`native-e2e/sync.spec.ts`, [native GUI testing](../native-gui-testing.md#encrypted-sync-17)) drives the real Sync panel on Linux against the owned HTTPS WebDAV server: each category enabled alone, no request before an explicit upload, both resources stored as age ciphertext, and a second install that previews the credentials and saves the reviewed one into its Secret Service.

An Android case (`mobile-e2e/specs/regression/sync/1540-encrypted-sync-webdav.e2e.ts`, [Android testing](../android-testing.md#encrypted-sync-against-an-owned-webdav-server-1540)) drives the real Sync panel in the packaged debug app against an owned HTTPS WebDAV server with its own CA: enrollment, the recovery key shown again from the native credential store after a restart, no request before the explicit upload, the credentials category left off, settings stored as age ciphertext, and a reset install that enrolls with the recovery key, previews and applies the host list. Its trust of the owned CA exists only in the `sync-tls-acceptance` emulator build; published builds keep the web PKI roots.

Not yet verified: a hosted WebDAV provider, physical Android and iOS secure-store enrollment and recovery-key display, applying imported credentials on mobile, the Windows and macOS sync panels, cross-device mobile lifecycle beyond a data reset, or an operational lost-device revocation exercise.

For setup and usage, see [sync](../sync.md). Return to the [documentation map](../README.md).
