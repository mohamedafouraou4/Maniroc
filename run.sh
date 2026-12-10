#!/usr/bin/env bash
# Run Maniroc locally with one command:   ./run.sh
#
# First run: installs the Python and npm dependencies and asks for the first admin account.
# Every run: rebuilds the frontend if its sources changed, then starts the web server and
# one render worker together. Ctrl+C stops both.
#
# Options (environment variables): PORT (default 8000), HOST (default 127.0.0.1).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
PY="$BACKEND/.venv/bin/python"
PORT="${PORT:-8000}"
HOST="${HOST:-127.0.0.1}"

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

# ---- system tools -------------------------------------------------------------------
missing=()
for tool in python3 node npm latex dvisvgm ffmpeg; do
  command -v "$tool" >/dev/null || missing+=("$tool")
done
if ((${#missing[@]})); then
  die "missing: ${missing[*]}. Install the system packages listed in docs/DEVELOPMENT.md (section 1)."
fi
if ! command -v bwrap >/dev/null && [[ "${MANIROC_ALLOW_UNSANDBOXED:-}" != "1" ]]; then
  die "bubblewrap (bwrap) is missing, and renders run only inside its sandbox. Install it: sudo dnf install bubblewrap"
fi

# ---- Python backend -----------------------------------------------------------------
if [[ ! -x "$PY" ]]; then
  say "Creating the Python environment (first run, takes a few minutes)"
  python3 -m venv "$BACKEND/.venv"
  "$BACKEND/.venv/bin/pip" install --quiet --upgrade pip
  "$BACKEND/.venv/bin/pip" install --quiet -e "$BACKEND"
fi

# ---- frontend -----------------------------------------------------------------------
# Reinstall when the lock file changed (new packages), not only on the first run.
# IBM_TELEMETRY_DISABLED turns off the install-time telemetry of IBM's Carbon packages.
if [[ ! -f "$FRONTEND/node_modules/.package-lock.json" ]] \
   || [[ "$FRONTEND/package-lock.json" -nt "$FRONTEND/node_modules/.package-lock.json" ]]; then
  say "Installing frontend packages"
  (cd "$FRONTEND" && IBM_TELEMETRY_DISABLED=true npm ci --no-audit --no-fund)
fi
dist_index="$FRONTEND/dist/index.html"
if [[ ! -f "$dist_index" ]] || [[ -n "$(find "$FRONTEND/src" "$FRONTEND/index.html" "$FRONTEND/public" \
      "$FRONTEND/package.json" "$FRONTEND/vite.config.ts" -newer "$dist_index" -print -quit)" ]]; then
  say "Building the frontend"
  (cd "$FRONTEND" && npm run --silent build >/dev/null)
fi

# ---- first admin --------------------------------------------------------------------
cd "$BACKEND"
users="$("$PY" -c 'from sqlalchemy import func, select
from maniroc.db import get_sessionmaker, init_db
from maniroc.models import User
init_db()
with get_sessionmaker()() as db: print(db.scalar(select(func.count()).select_from(User)))')"
if [[ "$users" == "0" ]]; then
  say "No account yet: create the admin account"
  read -rp "Your email: " email
  read -rp "Your name: " name
  "$PY" -m maniroc.cli create-admin --email "$email" --name "$name"
fi

# ---- start server and worker ----------------------------------------------------------
pids=()
stop() {
  trap - EXIT INT TERM
  ((${#pids[@]})) && kill "${pids[@]}" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap stop EXIT INT TERM

# Plain http on localhost cannot carry Secure cookies; keep them on when serving over HTTPS.
export MANIROC_SECURE_COOKIES="${MANIROC_SECURE_COOKIES:-0}"

"$PY" -m maniroc.render.worker &
pids+=($!)
"$BACKEND/.venv/bin/uvicorn" maniroc.main:app --host "$HOST" --port "$PORT" --log-level warning &
pids+=($!)

say "Maniroc is running at http://$HOST:$PORT  (Ctrl+C to stop)"
# If either process exits, stop the other one too.
wait -n "${pids[@]}"
