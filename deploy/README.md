# PictoRust 1.0 · Private HTTPS deployment

Use a maintained Linux host, Rust, the wasm32-unknown-unknown target, wasm-pack 0.13.1, OpenSSL and Caddy. Keep the relay on loopback. Restrict access to your network or VPN at the proxy or firewall. Serve the page and WebSockets through the same HTTPS origin. A local-only test is available with `bash scripts/start-private.sh`.

1. On a build host, run `bash scripts/build-local-mls.sh`. Install the resulting
   `build/pictorust-mls-local/pictochat-relay` into
   `/opt/pictorust/pictochat-relay`, and the two generated JS/WASM files into
   `/opt/pictorust/mls/`.
2. Create a locked `pictorust` service account without shell login.
   Install `deploy/pictorust.service` at
   `/etc/systemd/system/pictorust.service`.
3. Create `/etc/pictorust/relay.env` (owner root, permissions 0600).
   Use `PICTOCHAT_RELAY_SECRET=$(openssl rand -hex 32)` **once** at provisioning
   and retain that secret across restarts; replacing it invalidates
   outstanding room capabilities. Set `PICTORUST_PUBLIC_ORIGIN` to the **exact**
   `https://` origin of your domain (including explicit port if any) and
   `PICTORUST_MLS_ASSETS=/opt/pictorust/mls`. Never put the secret in a
   world-readable command line or a public repository.
4. Install `deploy/Caddyfile` in Caddy's configured Caddyfile location;
   provide `PICTORUST_DOMAIN=chat.example.org` to its systemd environment.
   Validate with `caddy validate --config /etc/caddy/Caddyfile` and reload.
5. Start `systemctl enable --now pictorust` after creating the directories.
   Verify internal `curl --fail http://127.0.0.1:8787/mls/healthz`,
   then external `curl --fail https://chat.example.org/mls/healthz`.
   Ensure `curl http://PUBLIC_IP:8787/` fails.
6. On two independent devices, use the original page, choose the A–E room,
   copy the invitation and open it on the guest device. Tap **Beitreten**.
   Confirm the eight digits by voice, enter them on the owner device and
   select **Zulassen**. Verify messages in both directions. Use HTTPS.

## Security architecture and limits

- The server rejects all experimental v2 packets while a valid public TLS
  origin is configured; only MLS-v3 is accepted over its public deployment.
- WSS is automatically used under HTTPS. An exact, allowlisted
  `PICTORUST_PUBLIC_ORIGIN` is required for browsers; arbitrary browser
  `Origin` and duplicated origins are rejected. The reverse proxy runs on
  the same machine as the loopback relay; forwarding headers are not
  authenticated and not trusted by the relay.
- Browser JavaScript, OpenMLS WASM, and its MLS private keys **stay on the
  client**. The relay transports ciphertext and transient Welcome material.
- The server and invitations are *ephemeral*. An invitation secret is a
  bearer credential: anyone possessing the link can request admission
  for 15 minutes from creation while the owner is online. Share only over a trustworthy channel and
  confirm the inviter's identity there; the pinned key in the link does not
  authenticate the human sender of the link.
- A guest losing its live WebSocket makes at most **three automatic
  recovery attempts per session** (one per interruption) while its owner remains online. It proves possession
  of the previous member-only relay token, has its old MLS leaf removed and
  revoked by the owner, then receives a new authenticated Welcome and fresh
  member bearer. It never silently continues with an unverified old epoch.
  All failed authentication/transport recovery is **fail-closed**.
  Refreshing the page, losing the owner, losing the invitation secret,
  restarting the server, recovering missed offline Commits, or attempting
  a fourth recovery still requires a **fresh invitation**. There is no
  durable MLS state, offline delivery or multi-device key backup.
- Rotating a link in the settings invalidates it for new requests including
  recovery. Previously accepted handoffs can finish for up to 120 seconds.
  To reconnect after rotation, request a fresh link. Expiration alone does
  not block recovery with the current secret and a live member token.
- Room-owner capabilities are held by the owner's browser, not ordinary
  invitees. If the owner's browser dies, the process-local owner-held
  group state is lost; restarting the server invalidates transient pending
  joins and device-token registrations.
- The normal relay requires MLS frames. Never set PICTORUST_LOCAL_VISUAL_TEST
  in this deployment. The legacy transport exists only for isolated UI tests.
- Remove devices under **Raum · Teilnehmer · PDF**. Removing a device does
  not recall previously delivered content. Rotate the invitation separately.
- Trust the host serving browser code. The comparison code is derived from
  public data. It requires an independent conversation with the guest.

## Rollback

Disable public ingress in Caddy first. Stop the local relay, back up only
your own configuration (do not upload tokens or group secrets), replace
the app binary and WASM/JS as an atomic matching version, and restart.
Version mismatches must return errors rather than falling back to v2.
