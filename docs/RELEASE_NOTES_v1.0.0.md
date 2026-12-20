# PictoRust 1.0.0

Private, live drawing rooms for self-hosting. This release publishes the existing project's source only.

## Start

On Linux with Rust, the wasm32-unknown-unknown target, wasm-pack 0.13.1 and OpenSSL, run `bash scripts/start-private.sh`. Open http://127.0.0.1:8787/ on the same host. For other devices use the [HTTPS deployment guide](https://github.com/MikailGtheG/pictorust/blob/v1.0.0/deploy/README.md).

1. Choose a nickname and tap A–E. Each tap starts a new private room. The letter chooses the artwork.
2. Copy the invitation and share it privately. Your guest chooses a name and taps **Beitreten**.
3. Ask the guest for the eight digits over a separate trusted channel. Enter them and tap **Zulassen**. Decline unexpected requests.
4. Draw, type or print. Use **Raum · Teilnehmer · PDF** to rotate the link or remove a device. EXIT clears the local chat and draft.

## Changes since RC3

- Preloaded message frames, one-tap host entry, separate guest flow, no token fields in the default interface.
- Guest approval bound to the invitation context and the exact OpenMLS KeyPackage. The comparison code is public verification data, never a password.
- Device removal revokes WebSocket access, cancels pending recovery and updates the MLS group. Normal relay sessions reject legacy v2 traffic.
- Pen widths survive copying and export. Tap the active pen to switch rainbow ink. The eraser cuts local strokes. CLEAR resets the draft and keeps chat history.
- Locked Rust dependencies and a local launcher with a fresh secret by default.

## Session limits

Rooms last up to six hours. Links accept new requests for 15 minutes. A link change blocks later recovery via the old link. A guest may reconnect three times while the host stays online. No offline history, persistent device keys or recovery of an owner after a reload. Start a fresh room if the owner loses state. Trust the server delivering the web application and handling admission. No external audit or certification is claimed.

For upgrades stop the old relay, replace the matching relay, JavaScript and WASM together, then reload all browsers. To roll back, rebuild v0.2.0-rc.3. Neither direction migrates live rooms.
