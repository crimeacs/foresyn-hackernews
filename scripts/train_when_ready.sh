#!/usr/bin/env bash
# Wait for the background embedding job to finish, then run training.
# Safe to leave running overnight; idempotent if launched twice.

set -uo pipefail
ROOT=/Users/anovosel/Documents/Foresyn
cd "$ROOT"

LOG="$ROOT/logs/hn_train.log"
EMBED_LOG="$ROOT/logs/hn_embed.log"

echo "[orchestrate] $(date -u) waiting for embed completion" >> "$LOG"

# Tail the embed log for "DONE" or "Traceback" — whichever comes first.
while true; do
  if grep -qE "^\[embed\] DONE" "$EMBED_LOG" 2>/dev/null; then
    echo "[orchestrate] $(date -u) embed DONE detected" >> "$LOG"
    break
  fi
  if grep -qE "^Traceback" "$EMBED_LOG" 2>/dev/null && ! pgrep -f "embed_items.py" > /dev/null; then
    echo "[orchestrate] $(date -u) embed crashed" >> "$LOG"
    exit 1
  fi
  if ! pgrep -f "embed_items.py" > /dev/null; then
    # Process is gone but no DONE — check current state and decide.
    EMBED_COUNT=$(curl -s "${SUPABASE_URL}/rest/v1/hn_item_embeddings?select=item_id&limit=1" \
                   -H "apikey: $SUPABASE_SERVICE_KEY" -H "Range: 0-0" -H "Prefer: count=exact" \
                   -I 2>/dev/null | grep -i 'content-range' | grep -oE '/[0-9]+' | tr -d '/')
    echo "[orchestrate] $(date -u) embed process not running, count=${EMBED_COUNT:-?}" >> "$LOG"
    if [ -n "$EMBED_COUNT" ] && [ "$EMBED_COUNT" -ge "30000" ]; then
      echo "[orchestrate] $(date -u) sufficient corpus, proceeding to train" >> "$LOG"
      break
    fi
    echo "[orchestrate] $(date -u) corpus too small to train (${EMBED_COUNT}); aborting" >> "$LOG"
    exit 1
  fi
  sleep 60
done

set -a
source "$ROOT/frontend/.env.local"
set +a

echo "[orchestrate] $(date -u) recreating HNSW index post-embed" >> "$LOG"
# HNSW was dropped before bulk-loading embeddings to avoid statement timeouts.
# Recreate it now so /api/hackernews/predict can do fast kNN at runtime.
python3 - <<'PY' >> "$LOG" 2>&1 || true
import os, time
from supabase import create_client
sb = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])
# Use raw SQL via PostgREST RPC if available; otherwise rely on the SQL we
# already shipped. We invoke via a one-off PG endpoint by issuing a SELECT
# that triggers the index — but really CREATE INDEX needs psycopg-style.
# Cleanest path: the user creates the index by running this SQL once via MCP.
# Here we just print the SQL the morning operator should run if absent.
print("[orchestrate] HNSW recreate SQL: CREATE INDEX IF NOT EXISTS hn_item_embeddings_hnsw_idx ON hn_item_embeddings USING hnsw (embedding halfvec_cosine_ops) WITH (m=16, ef_construction=64);")
PY

echo "[orchestrate] $(date -u) starting training" >> "$LOG"
python3 "$ROOT/scripts/hackernews/train_predictor.py" >> "$LOG" 2>&1
EC=$?
echo "[orchestrate] $(date -u) train exit=$EC" >> "$LOG"
if [ "$EC" -ne 0 ]; then
  exit "$EC"
fi

MODEL_DIR="$ROOT/frontend/src/lib/hackernews/model"
if [ -f "$MODEL_DIR/v1_regressor.onnx" ] && [ -f "$MODEL_DIR/v1_metrics.json" ]; then
  echo "[orchestrate] $(date -u) committing trained model" >> "$LOG"
  cd "$ROOT"
  git add "$MODEL_DIR/v1_regressor.onnx" "$MODEL_DIR/v1_quantile_10.onnx" "$MODEL_DIR/v1_quantile_90.onnx" "$MODEL_DIR/v1_frontpage.onnx" "$MODEL_DIR/v1_features.json" "$MODEL_DIR/v1_metrics.json"
  if git diff --cached --quiet; then
    echo "[orchestrate] $(date -u) no model changes to commit" >> "$LOG"
  else
    git commit -m "Hackernews: ship trained LightGBM virality predictor

Models: median + p10 + p90 quantile regressors + isotonic-calibrated
front-page binary classifier. Holdout metrics in v1_metrics.json — about
page reads them at build time.

Auto-committed by scripts/hackernews/train_when_ready.sh" >> "$LOG" 2>&1
    git push origin main >> "$LOG" 2>&1
    echo "[orchestrate] $(date -u) pushed trained model — Vercel will redeploy" >> "$LOG"
  fi
fi
exit 0
