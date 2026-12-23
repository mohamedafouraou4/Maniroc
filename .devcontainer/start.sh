#!/usr/bin/env bash
# Starts Maniroc in the background each time the codespace starts. The log is backend/data/server.log.
# Before the main admin exists there is nothing to start: run ./run.sh once in a terminal.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p backend/data

if curl -fs -o /dev/null http://127.0.0.1:8000/api/health; then
  echo "Maniroc is already running."
  exit 0
fi
# With no terminal, run.sh stops instead of asking for the admin's name.
setsid nohup ./run.sh >backend/data/server.log 2>&1 </dev/null &
for _ in $(seq 30); do
  sleep 1
  if curl -fs -o /dev/null http://127.0.0.1:8000/api/health; then
    echo "Maniroc is running on port 8000."
    exit 0
  fi
done
echo "Maniroc did not start. If the main admin does not exist yet, run ./run.sh in a terminal; otherwise see backend/data/server.log."
