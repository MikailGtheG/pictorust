# PictoRust v0.2.0-rc.3

Source-only technical preview for testing. No production binaries or independent security certification.

## Changes

- New invitations expire after 15 minutes, or sooner if the room ends. Owners can replace the link under **Raum-Einladung → Link erneuern** and copy the replacement. Copying alone leaves the deadline unchanged.
- Rotation blocks new requests using the previous link, including reconnects. Connected guests remain in the chat. Requests already accepted can finish within their original two-minute window.
- A guest can recover from up to three separate WebSocket interruptions per page session. Each replacement requires the current invitation secret, a live member token and the online owner. The old token is revoked and a fresh Welcome is issued. An expired but unrotated link works only for authenticated recovery.
- Consumed Welcome receipts release their queue slots immediately. Expired temporary rooms are reclaimed on subsequent registration or token issuance.
- Chromium tests cover repeated recovery, old-token rejection, chat in both directions and link replacement over loopback and HTTPS/WSS.

## Installation and rollback

Use Bash, Rust, the wasm32-unknown-unknown target, wasm-pack 0.13.1 and OpenSSL on Linux. Run `bash scripts/build-local-mls.sh` from the source root. Follow [deployment instructions](https://github.com/MikailGtheG/pictorust/blob/v0.2.0-rc.3/deploy/README.md) for a fresh relay secret and the local launcher. Restarting ends all rooms. Replace the relay and WASM together and reload both browsers. For rollback rebuild v0.2.0-rc.2 and create fresh rooms.

## Limits

The invitation is a bearer credential. Verify the sender separately. Rotation does not remove current members. Recovery stops on failed verification. No durable group state, owner recovery, offline delivery or catch-up after reload. Independent audit, real-device testing and redistribution review remain open. See [credits](https://github.com/MikailGtheG/pictorust/blob/v0.2.0-rc.3/CREDITS.md).
