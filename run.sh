#!/usr/bin/env bash
# Run Maniroc locally with one command:   ./run.sh
#
# First run: installs the Python and npm dependencies and creates the main admin account.
# Every run: rebuilds the frontend if its sources changed, then starts the web server and
# one render worker together. Ctrl+C stops both.
#
# Options (environment variables): PORT (default 8000), HOST (default 127.0.0.1).
# Other settings can go in a .env file beside this script (see docs/DEVELOPMENT.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend"
PY="$BACKEND/.venv/bin/python"
# Private settings (keys), kept out of git.
if [[ -f "$ROOT/.env" ]]; then
  set -a; . "$ROOT/.env"; set +a
fi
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
# Figures need TikZ; pgfplots only for plots (axis), so its absence is a warning.
if ! kpsewhich tikz.sty >/dev/null 2>&1; then
  die "TikZ is missing, and figures need it. Install it: sudo dnf install texlive-pgf"
fi
if ! kpsewhich pgfplots.sty >/dev/null 2>&1; then
  printf '\033[33mWarning: pgfplots is missing: figures with \\begin{axis} will fail. Install it: sudo dnf install texlive-pgfplots\033[0m\n' >&2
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
if [[ ! -f "$FRONTEND/node_modules/.package-lock.json" ]] \
   || [[ "$FRONTEND/package-lock.json" -nt "$FRONTEND/node_modules/.package-lock.json" ]]; then
  say "Installing frontend packages"
  (cd "$FRONTEND" && npm ci --no-audit --no-fund)
fi
dist_index="$FRONTEND/dist/index.html"
if [[ ! -f "$dist_index" ]] || [[ -n "$(find "$FRONTEND/src" "$FRONTEND/index.html" "$FRONTEND/public" \
      "$FRONTEND/package.json" "$FRONTEND/vite.config.ts" -newer "$dist_index" -print -quit)" ]]; then
  say "Building the frontend"
  (cd "$FRONTEND" && npm run --silent build >/dev/null)
fi

# ---- main admin ---------------------------------------------------------------------
# The main admin's email is MANIROC_ADMIN_EMAIL (default in backend/maniroc/config.py).
# If that account does not exist yet, create it now.
cd "$BACKEND"
admin_state="$("$PY" -c 'from sqlalchemy import select
from maniroc.config import get_settings
from maniroc.db import get_sessionmaker, init_db
from maniroc.models import User
init_db()
email = get_settings().main_admin_email
with get_sessionmaker()() as db:
    u = db.scalar(select(User).where(User.email == email))
print("ok" if u and u.role == "admin" and u.is_active else "missing", email)')"
if [[ "$admin_state" == missing* ]]; then
  say "Create the main admin account (${admin_state#missing })"
  read -rp "Your name: " name
  "$PY" -m maniroc.cli create-admin --name "$name"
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
