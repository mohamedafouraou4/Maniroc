#!/usr/bin/env bash
# Runs once when the codespace is created: installs the packages and checks the sandbox.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

(cd backend && python3 -m venv .venv && .venv/bin/pip install --quiet -e .) &
backend=$!
(cd frontend && npm ci --no-audit --no-fund && npm run --silent build) &
frontend=$!
wait "$backend"
wait "$frontend"

if ! bwrap --unshare-all --ro-bind / / --proc /proc --dev /dev true; then
  echo "bubblewrap cannot start here: renders will fail. Do not work around it with MANIROC_ALLOW_UNSANDBOXED." >&2
  exit 1
fi
