#!/bin/bash
# Deploy hackernews embedding service to Fleet via systemd.
# Usage: scripts/hackernews/deploy_embed_service.sh
#
# Requires: ssh fleet alias resolvable, sentence-transformers + torch + fastapi
# already installed in the box's python env (or installable via pip).
set -euo pipefail

REMOTE="fleet"
TARGET_DIR="\$HOME/foresyn-hn-embed"
SERVICE_NAME="hn-embed"
PORT="${PORT:-8011}"
TOKEN="${HN_EMBED_TOKEN:-}"

if [ -z "$TOKEN" ]; then
  echo "warning: HN_EMBED_TOKEN unset; service will run without auth"
fi

LOCAL_FILE="$(dirname "$0")/embed_service.py"
echo "[deploy] copying $LOCAL_FILE → $REMOTE:$TARGET_DIR/"
ssh "$REMOTE" "mkdir -p $TARGET_DIR"
scp "$LOCAL_FILE" "$REMOTE:$TARGET_DIR/embed_service.py"

UNIT=$(cat <<EOF
[Unit]
Description=Hackernews GTE-L embedding service
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/foresyn-hn-embed
Environment=PYTHONUNBUFFERED=1
Environment=HN_EMBED_TOKEN=$TOKEN
Environment=OMP_NUM_THREADS=2
ExecStart=%h/.local/bin/uvicorn embed_service:app --host 0.0.0.0 --port $PORT
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
)

echo "[deploy] writing systemd user unit on $REMOTE"
ssh "$REMOTE" bash -s <<EOF
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/$SERVICE_NAME.service <<UNIT
$UNIT
UNIT

# Install deps if missing
if ! python3 -c 'import sentence_transformers, fastapi, uvicorn' 2>/dev/null; then
  echo "[deploy] installing python deps"
  pip3 install --user --quiet sentence-transformers fastapi uvicorn
fi

systemctl --user daemon-reload
systemctl --user enable --now $SERVICE_NAME.service
sleep 2
systemctl --user status $SERVICE_NAME.service --no-pager | head -20
EOF

echo "[deploy] hitting health check"
ssh "$REMOTE" curl -sf "http://127.0.0.1:$PORT/health" && echo
echo "[deploy] done. exposed on port $PORT (loopback). Wire to Vercel via tunnel or public hostname."
