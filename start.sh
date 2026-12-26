#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
(cd backend && ../.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000) &
api_pid=$!
cleanup(){ kill "$api_pid" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
cd frontend
npm install
npm run dev -- --host 127.0.0.1
