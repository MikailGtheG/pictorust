#!/usr/bin/env bash
# Private Linux launcher. Default to a fresh in-memory relay secret per run.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."
unset PICTORUST_LOCAL_VISUAL_TEST
if [[ -z "${PICTOCHAT_RELAY_SECRET:-}" ]]; then
  PICTOCHAT_RELAY_SECRET="$(openssl rand -hex 32)"
  export PICTOCHAT_RELAY_SECRET
fi
if [[ ! "$PICTOCHAT_RELAY_SECRET" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo 'Invalid relay secret (expected 64 hex digits)' >&2
  exit 1
fi
bash scripts/build-local-mls.sh
cd build/pictorust-mls-local
sha256sum -c SHA256SUMS
exec ./run.sh
