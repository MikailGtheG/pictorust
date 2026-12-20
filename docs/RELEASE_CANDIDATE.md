# PictoRust 1.0 private release scope

[Release notes](RELEASE_NOTES_v1.0.0.md) · [Operation](../deploy/README.md) · [Credits](../CREDITS.md)

The supported use case is live, temporary, self-hosted rooms. The owner and invited guests trust the deployed web application, relay admission logic and their own browsers. No external review or binary distribution is part of the release process.

## Required checks

- Build the Rust relay in release mode with locked dependencies. Test room expiry, admission, revocation, per-device membership and the OpenMLS client.
- Build the WASM module. Test actual Chromium sessions over loopback HTTP and a local HTTPS/WSS termination proxy. Check denial, code matching, re-entry, rotation, removal and cleanup.
- Verify the original sprites, keyboard and drawing controls, multilingual input, mobile viewport and pixel-rendered A4 exports.
- Publish the exact tested source commit on master after the integration workflow succeeds. Never include a live relay secret, guest code, access token or user history in release artifacts.

## Boundaries

The host is online for admission and recovery. Closing a tab or restarting the relay loses transient state. A fresh room replaces a lost host. Guests never receive prior messages. Receipts expire in two minutes. The relay can see room IDs, membership operations and traffic metadata. The browser comparison code must travel separately from the invite and does not establish a permanent identity. No promise of security against a compromised browser or deployment is made.
