"""Train the HN virality predictor.

Pipeline:
 1. Pull all hn_items with embeddings from Supabase (paged).
 2. Build a hnswlib index on the corpus embeddings (cosine).
 3. For each row, retrieve top-50 nearest neighbors EXCLUDING self.
 4. Build the same feature vector schema TS uses at inference time.
 5. Chronological split: train < TRAIN_UNTIL, val < VAL_UNTIL, holdout = rest.
 6. Train LightGBM:
      - Median (objective=regression) on log1p(score)
      - Quantile @ 0.1 and 0.9 (lower/upper interval)
      - Binary classifier on score>=100 with isotonic calibration
 7. Print Spearman ρ, MAE, AUC, Brier, P@30 on holdout.
 8. Export ONNX models + features.json + metrics.json into the frontend.

Run after `embed_items.py` is done. Idempotent — overwrites prior model files.
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import numpy as np
from supabase import create_client

SUPA_URL = os.environ["SUPABASE_URL"]
SUPA_KEY = os.environ["SUPABASE_SERVICE_KEY"]

ROOT = Path(__file__).resolve().parent.parent.parent
MODEL_DIR = ROOT / "frontend" / "src" / "lib" / "hackernews" / "model"
MODEL_DIR.mkdir(parents=True, exist_ok=True)

TRAIN_UNTIL = datetime(2025, 7, 1)
VAL_UNTIL = datetime(2025, 12, 1)

FEATURE_NAMES = [
    "nbr_count",
    "nbr_score_p10",
    "nbr_score_p50",
    "nbr_score_p90",
    "nbr_score_max",
    "nbr_score_mean",
    "nbr_density",
    "nbr_recency_mean_days",
    "nbr_frontpage_rate",
    "nbr_count_above_100",
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
    "is_weekend",
    "domain_log_count",
    "domain_mean_log_score",
    "is_github",
    "is_arxiv",
    "is_youtube",
    "is_blog_heuristic",
    "has_url",
    "title_len_chars",
    "title_len_words",
    "has_question_mark",
    "has_show_hn",
    "has_ask_hn",
    "has_colon",
    "starts_with_year",
    "all_caps_ratio",
    "digit_ratio",
    "has_brackets",
    # v1 + viral_direction (2026-05-09): cos(query_emb, mean(viral_train) -
    # mean(dead_train)). Single scalar projection of the query embedding onto
    # the global "viral direction" in the corpus. Empirically lifts spearman
    # ~0.04 on the 30K shootout, robust across embedding model choices.
    "viral_direction",
]


def parse_embedding(raw: Any) -> np.ndarray | None:
    if raw is None:
        return None
    if isinstance(raw, list):
        return np.array(raw, dtype=np.float32)
    if isinstance(raw, str):
        s = raw.strip()
        if s.startswith("[") and s.endswith("]"):
            try:
                return np.array([float(x) for x in s[1:-1].split(",")], dtype=np.float32)
            except Exception:
                return None
    return None


def title_features(title: str, url: str | None, body: str | None) -> dict[str, float]:
    t = title or ""
    lower = t.lower()
    words = [w for w in t.split() if w]
    letters = "".join(ch for ch in t if ch.isalpha())
    upper = "".join(ch for ch in t if ch.isupper())
    digits = "".join(ch for ch in t if ch.isdigit())
    if url:
        try:
            host = (urlparse(url).hostname or "").lower().replace("www.", "")
        except Exception:
            host = ""
    else:
        host = ""
    is_github = 1.0 if host == "github.com" else 0.0
    is_arxiv = 1.0 if host == "arxiv.org" else 0.0
    is_youtube = 1.0 if host in ("youtube.com", "youtu.be") else 0.0
    is_blog = 1.0 if host and any(s in host for s in ("substack.com", "medium.com", "wordpress.com", ".blog")) else 0.0
    return {
        "is_github": is_github,
        "is_arxiv": is_arxiv,
        "is_youtube": is_youtube,
        "is_blog_heuristic": is_blog,
        "has_url": 1.0 if url else 0.0,
        "title_len_chars": float(len(t)),
        "title_len_words": float(len(words)),
        "has_question_mark": 1.0 if "?" in t else 0.0,
        "has_show_hn": 1.0 if lower.startswith("show hn") else 0.0,
        "has_ask_hn": 1.0 if lower.startswith("ask hn") else 0.0,
        "has_colon": 1.0 if ":" in t else 0.0,
        "starts_with_year": 1.0 if (len(t) >= 4 and t[:4].isdigit() and 1900 <= int(t[:4]) <= 2100) else 0.0,
        "all_caps_ratio": (len(upper) / max(1, len(letters))) if letters else 0.0,
        "digit_ratio": (len(digits) / max(1, len(t))) if t else 0.0,
        "has_brackets": 1.0 if ("[" in t or "]" in t) else 0.0,
    }


def time_features(ts: datetime) -> dict[str, float]:
    hour = ts.hour
    dow = ts.weekday()
    return {
        "hour_sin": math.sin(2 * math.pi * hour / 24),
        "hour_cos": math.cos(2 * math.pi * hour / 24),
        "dow_sin": math.sin(2 * math.pi * dow / 7),
        "dow_cos": math.cos(2 * math.pi * dow / 7),
        "is_weekend": 1.0 if dow in (5, 6) else 0.0,
    }


def fetch_corpus() -> tuple[list[dict], np.ndarray]:
    """Fetch corpus via psycopg2 (bypasses PostgREST 8s statement_timeout that
    would kill us at >50K rows). DATABASE_URL points at the session pooler."""
    import psycopg2
    import psycopg2.extras
    DB_URL = os.environ.get("DATABASE_URL")
    if not DB_URL:
        raise RuntimeError("DATABASE_URL required for trainer (psycopg2 path)")
    PAGE = 1000
    items_by_id: dict[int, dict] = {}
    embeddings: list[tuple[int, np.ndarray]] = []

    def _connect():
        c = psycopg2.connect(DB_URL, keepalives=1, keepalives_idle=30,
                             keepalives_interval=10, keepalives_count=5)
        c.autocommit = True
        cu = c.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cu.execute("SET statement_timeout = 0")
        return c, cu

    conn, cur = _connect()

    # Pass 1: page through hn_item_embeddings by item_id ascending.
    # Auto-reconnect on transient SSL drops (Supabase free-tier IO budget
    # exhaustion will kill connections after 30+ min of sustained reads).
    cursor_id = -1
    while True:
        for attempt in range(5):
            try:
                cur.execute(
                    "SELECT item_id, embedding FROM hn_item_embeddings WHERE item_id > %s ORDER BY item_id LIMIT %s",
                    (cursor_id, PAGE),
                )
                data = cur.fetchall()
                break
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as e:
                print(f"[fetch] page error (attempt {attempt+1}/5): {e}; reconnecting...", flush=True)
                try: conn.close()
                except Exception: pass
                time.sleep(2 ** attempt)
                conn, cur = _connect()
        else:
            raise RuntimeError("page failed after 5 reconnect attempts")
        if not data:
            break
        for r in data:
            emb = parse_embedding(r.get("embedding"))
            if emb is None or emb.shape[0] != 3072:
                continue
            embeddings.append((r["item_id"], emb))
        cursor_id = max(r["item_id"] for r in data)
        if len(embeddings) % 10000 < PAGE:
            print(f"[fetch] embeddings cursor={cursor_id} count={len(embeddings)}", flush=True)
        if len(data) < PAGE:
            break

    # Pass 2: pull metadata in batches via the WHERE id = ANY(%s) form.
    # psycopg2 returns TIMESTAMPTZ as datetime; the rest of the trainer expects
    # ISO strings (chrono_split does .replace("Z", ...) on r["time"]).
    ids = [iid for iid, _ in embeddings]
    BATCH = 1000
    for i in range(0, len(ids), BATCH):
        chunk = ids[i : i + BATCH]
        for attempt in range(5):
            try:
                cur.execute(
                    "SELECT id, title, url, domain, score, descendants, time, body FROM hn_items WHERE id = ANY(%s)",
                    (chunk,),
                )
                fetched = cur.fetchall()
                break
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as e:
                print(f"[fetch] items page error (attempt {attempt+1}/5): {e}; reconnecting...", flush=True)
                try: conn.close()
                except Exception: pass
                time.sleep(2 ** attempt)
                conn, cur = _connect()
        else:
            raise RuntimeError("items page failed after 5 reconnect attempts")
        for r in fetched:
            d = dict(r)
            t = d.get("time")
            if hasattr(t, "isoformat"):
                d["time"] = t.isoformat()
            items_by_id[d["id"]] = d
        if (i // BATCH) % 5 == 0:
            print(f"[fetch] items so far={len(items_by_id)} / {len(ids)}", flush=True)

    cur.close()
    conn.close()

    rows = []
    M_list = []
    for iid, emb in embeddings:
        it = items_by_id.get(iid)
        if not it:
            continue
        rows.append(it)
        M_list.append(emb)
    if not rows:
        raise RuntimeError("no embedded rows matched hn_items")
    M = np.vstack(M_list)
    norms = np.linalg.norm(M, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    M = M / norms
    print(f"[fetch] DONE rows={len(rows)} (embeddings={len(embeddings)}, items={len(items_by_id)})", flush=True)
    return rows, M.astype(np.float32)


def chunked_knn(M: np.ndarray, k: int, chunk: int = 512) -> tuple[np.ndarray, np.ndarray]:
    """Cosine kNN. M is L2-normalized. Returns (labels, distances).
    Distances are 1 - cosine_similarity, matching hnswlib's cosine convention.

    Uses faiss IndexFlatIP (exact, GPU-friendly when available) when N>20K to
    keep wall time tractable at 500K-corpus scale. Falls back to numpy
    brute-force on smaller corpora where faiss build overhead doesn't pay
    off and the result is bit-exact equivalent.
    """
    n = M.shape[0]
    if n >= 20000:
        try:
            import faiss  # type: ignore
            print(f"[knn] using faiss IndexFlatIP for n={n}", flush=True)
            d = M.shape[1]
            index = faiss.IndexFlatIP(d)
            index.add(M)
            sims_full = np.zeros((n, k), dtype=np.float32)
            labels_full = np.zeros((n, k), dtype=np.int64)
            BLOCK = 2048
            for start in range(0, n, BLOCK):
                end = min(start + BLOCK, n)
                D, I = index.search(M[start:end], k)
                sims_full[start:end] = D
                labels_full[start:end] = I
                if start % (BLOCK * 4) == 0:
                    print(f"[knn] faiss {end}/{n}", flush=True)
            return labels_full.astype(np.int32), 1.0 - sims_full
        except ImportError:
            print("[knn] faiss not available, falling back to numpy brute-force", flush=True)

    labels = np.zeros((n, k), dtype=np.int32)
    sims = np.zeros((n, k), dtype=np.float32)
    for start in range(0, n, chunk):
        end = min(start + chunk, n)
        sim_block = M[start:end] @ M.T
        part = np.argpartition(-sim_block, kth=k - 1, axis=1)[:, :k]
        rows_idx = np.arange(end - start)[:, None]
        top_sims = sim_block[rows_idx, part]
        order = np.argsort(-top_sims, axis=1)
        labels[start:end] = part[rows_idx, order]
        sims[start:end] = top_sims[rows_idx, order]
        if start % (chunk * 8) == 0:
            print(f"[knn] {end}/{n}", flush=True)
    return labels, 1.0 - sims


def export_domain_lookups(rows: list[dict], train_idx: list[int]) -> tuple[dict[str, int], dict[str, float]]:
    """Build the inference-side domain lookups from the *training* split only
    (no leakage from val/holdout). The previous file shipped a top-1000 cap
    which left HN front-page long-tail domains (>10K-row corpora often have
    a long tail of ~28K domains) silently mapped to 0 at inference. We
    keep the cap loose: top-10K domains by frequency, which empirically
    covers >95% of front-page submissions."""
    counts: dict[str, int] = {}
    score_sum: dict[str, float] = {}
    for i in train_idx:
        r = rows[i]
        d = (r.get("domain") or "").lower()
        if not d:
            continue
        counts[d] = counts.get(d, 0) + 1
        score_sum[d] = score_sum.get(d, 0.0) + math.log1p(max(0, int(r.get("score") or 0)))
    mean_log: dict[str, float] = {d: score_sum[d] / counts[d] for d in counts}
    TOP_N = int(os.environ.get("DOMAIN_TOP_N", "10000"))
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:TOP_N]
    counts_top = {k: v for k, v in top}
    mean_top = {k: mean_log[k] for k, _ in top}
    print(f"[domain] exporting top {len(counts_top)} domains (corpus has {len(counts)} unique)", flush=True)
    (MODEL_DIR / "v1_domain_counts.json").write_text(json.dumps(counts_top))
    (MODEL_DIR / "v1_domain_mean_log_score.json").write_text(json.dumps(mean_top, separators=(",", ":")))
    return counts, mean_log


def viral_direction(M: np.ndarray, rows: list[dict], train_idx: list[int],
                    hi_score: int = 100, lo_score: int = 2) -> tuple[np.ndarray, np.ndarray | None]:
    """Compute the viral_direction feature for every row.

    centroid = mean(train embeddings with score>=hi_score)
             - mean(train embeddings with score<=lo_score)
    feature = cos(row_embedding, centroid_normalized)

    Returns (per-row scalar projection, centroid vector or None).
    The centroid is persisted to v1_features.json so the inference path can
    compute the same projection for query embeddings.
    """
    train_arr = np.asarray(train_idx)
    scores = np.array([int(rows[i].get("score") or 0) for i in train_arr])
    hi = train_arr[scores >= hi_score]
    lo = train_arr[scores <= lo_score]
    print(f"[viral] high(score>={hi_score})={len(hi)}  low(score<={lo_score})={len(lo)}", flush=True)
    if len(hi) < 50 or len(lo) < 50:
        print("[viral] insufficient pos/neg cohort, returning zeros", flush=True)
        return np.zeros(len(rows), dtype=np.float32), None
    centroid = M[hi].mean(axis=0) - M[lo].mean(axis=0)
    centroid /= max(1e-12, float(np.linalg.norm(centroid)))
    proj = (M @ centroid).astype(np.float32)
    print(f"[viral] direction range=[{proj.min():.3f},{proj.max():.3f}] mean={proj.mean():.3f} std={proj.std():.3f}", flush=True)
    return proj, centroid.astype(np.float32)


def compute_features(rows: list[dict], M: np.ndarray, train_idx: list[int] | None = None,
                     vd_proj: np.ndarray | None = None) -> np.ndarray:
    print(f"[feat] computing for {len(rows)} rows (brute-force kNN, time-causal)", flush=True)
    # Pull more candidates per row so that after time-causal filtering we still
    # have ~50 valid neighbors for the older items (younger items naturally
    # have more older candidates available).
    K = 200
    labels, dists = chunked_knn(M, K)

    # Precompute parsed times per row once (used for time-causal kNN filter).
    parsed_t: list[datetime | None] = []
    for r in rows:
        try:
            parsed_t.append(datetime.fromisoformat(r["time"].replace("Z", "+00:00")))
        except Exception:
            parsed_t.append(None)

    # Domain frequency + per-domain mean log-score, computed from the TRAIN
    # split only — must mirror what export_domain_lookups writes to
    # v1_domain_*.json so the in-training feature distribution matches what
    # production sees at inference. Using the full corpus here was a real
    # leak: holdout rows' own domains contributed to "training" features,
    # AND the magnitudes diverged from the train-only export (median
    # log-count drift 0.157, max 0.847 per leakage_audit.py 2026-05-09).
    domain_source = train_idx if train_idx is not None else list(range(len(rows)))
    domain_counts: dict[str, int] = {}
    domain_score_sum: dict[str, float] = {}
    for i in domain_source:
        r = rows[i]
        d = (r.get("domain") or "").lower()
        if d:
            domain_counts[d] = domain_counts.get(d, 0) + 1
            domain_score_sum[d] = domain_score_sum.get(d, 0.0) + math.log1p(max(0, int(r.get("score") or 0)))
    domain_mean_log: dict[str, float] = {
        d: domain_score_sum[d] / domain_counts[d] for d in domain_counts
    }

    feat = np.zeros((len(rows), len(FEATURE_NAMES)), dtype=np.float32)
    short_neighbor_count = 0

    for i, row in enumerate(rows):
        my_t = parsed_t[i]
        # Time-causal kNN: neighbors must be strictly older than the
        # candidate. Take top-50 of those.
        ne_idx_full = []
        ne_dist_full = []
        for j, dij in zip(labels[i], dists[i]):
            if j == i:
                continue
            nt = parsed_t[j]
            if my_t is not None and nt is not None and nt >= my_t:
                continue
            ne_idx_full.append(j)
            ne_dist_full.append(dij)
            if len(ne_idx_full) >= 50:
                break
        ne_idx = ne_idx_full
        ne_dists = ne_dist_full
        if not ne_idx:
            continue
        if len(ne_idx) < 30:
            short_neighbor_count += 1
        ne_scores = [int(rows[j].get("score") or 0) for j in ne_idx]
        ne_log = np.log1p(np.maximum(0, ne_scores))
        ne_log_sorted = np.sort(ne_log)
        cosines = 1.0 - np.array(ne_dists, dtype=np.float32)
        ne_times = []
        for j in ne_idx:
            t = parsed_t[j]
            if t is None or my_t is None:
                age_days = 365.0
            else:
                age_days = max(0.0, (my_t - t).total_seconds() / 86400)
            ne_times.append(age_days)
        fp_hits = sum(1 for j in ne_idx if (rows[j].get("score") or 0) >= 100 or (rows[j].get("descendants") or 0) >= 50)
        above100 = sum(1 for j in ne_idx if (rows[j].get("score") or 0) >= 100)

        ts = my_t if my_t is not None else datetime.fromisoformat("2024-01-01T00:00:00+00:00")
        tf = time_features(ts)
        title = row.get("title") or ""
        url = row.get("url")
        body = row.get("body")
        ttf = title_features(title, url, body)
        domain = (row.get("domain") or "").lower()
        domain_log_count = math.log1p(domain_counts.get(domain, 0))
        # New feature: mean log-score of all corpus posts on this domain.
        # Long-tail unknown domains get 0 — same baseline the trainer
        # emits for any domain we've never seen.
        domain_mean_log_score = domain_mean_log.get(domain, 0.0)

        f = {
            "nbr_count": float(len(ne_idx)),
            "nbr_score_p10": float(np.quantile(ne_log_sorted, 0.1)),
            "nbr_score_p50": float(np.quantile(ne_log_sorted, 0.5)),
            "nbr_score_p90": float(np.quantile(ne_log_sorted, 0.9)),
            "nbr_score_max": float(ne_log_sorted[-1]),
            "nbr_score_mean": float(np.mean(ne_log)),
            "nbr_density": float(np.mean(cosines)),
            "nbr_recency_mean_days": float(np.mean(ne_times)),
            "nbr_frontpage_rate": fp_hits / len(ne_idx),
            "nbr_count_above_100": float(above100),
            "domain_log_count": domain_log_count,
            "domain_mean_log_score": domain_mean_log_score,
            **tf,
            **ttf,
            "viral_direction": float(vd_proj[i]) if vd_proj is not None else 0.0,
        }
        for k_idx, k in enumerate(FEATURE_NAMES):
            feat[i, k_idx] = f[k]

    if short_neighbor_count:
        print(f"[feat] {short_neighbor_count} rows had <30 time-causal neighbors (oldest items)", flush=True)
    return feat


def chrono_split(rows: list[dict]) -> tuple[list[int], list[int], list[int]]:
    train_idx, val_idx, hold_idx = [], [], []
    for i, r in enumerate(rows):
        try:
            t = datetime.fromisoformat(r["time"].replace("Z", "+00:00")).replace(tzinfo=None)
        except Exception:
            continue
        if t < TRAIN_UNTIL:
            train_idx.append(i)
        elif t < VAL_UNTIL:
            val_idx.append(i)
        else:
            hold_idx.append(i)
    return train_idx, val_idx, hold_idx


def train(rows: list[dict], X: np.ndarray) -> dict[str, Any]:
    import lightgbm as lgb
    from scipy.stats import spearmanr
    from sklearn.metrics import roc_auc_score, brier_score_loss
    from sklearn.isotonic import IsotonicRegression

    y_log = np.log1p(np.maximum(0, np.array([int(r.get("score") or 0) for r in rows], dtype=np.float64)))
    y_fp = np.array([1 if (r.get("score") or 0) >= 100 else 0 for r in rows], dtype=np.int32)

    train_idx, val_idx, hold_idx = chrono_split(rows)
    print(f"[split] train={len(train_idx)} val={len(val_idx)} hold={len(hold_idx)}", flush=True)
    if len(hold_idx) < 200:
        # Fall back to random split for the metrics — annotated in metrics.json.
        rng = np.random.default_rng(0)
        all_idx = np.arange(len(rows))
        rng.shuffle(all_idx)
        n_tr = int(0.7 * len(all_idx)); n_va = int(0.15 * len(all_idx))
        train_idx = all_idx[:n_tr].tolist()
        val_idx = all_idx[n_tr : n_tr + n_va].tolist()
        hold_idx = all_idx[n_tr + n_va :].tolist()
        split_kind = "random"
    else:
        split_kind = "chronological"

    Xtr, ytr_log = X[train_idx], y_log[train_idx]
    Xva, yva_log = X[val_idx], y_log[val_idx]
    Xho, yho_log = X[hold_idx], y_log[hold_idx]
    yho_fp = y_fp[hold_idx]

    common = dict(
        learning_rate=0.05,
        num_leaves=63,
        min_data_in_leaf=20,
        feature_fraction=0.9,
        bagging_fraction=0.9,
        bagging_freq=5,
        verbose=-1,
    )

    print("[train] median regressor", flush=True)
    m_median = lgb.train(
        {**common, "objective": "regression", "metric": "mae"},
        lgb.Dataset(Xtr, label=ytr_log),
        num_boost_round=500,
        valid_sets=[lgb.Dataset(Xva, label=yva_log)],
        callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)],
    )

    def quantile(alpha):
        return lgb.train(
            {**common, "objective": "quantile", "alpha": alpha, "metric": "quantile"},
            lgb.Dataset(Xtr, label=ytr_log),
            num_boost_round=500,
            valid_sets=[lgb.Dataset(Xva, label=yva_log)],
            callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)],
        )

    print("[train] q10", flush=True)
    m_q10 = quantile(0.1)
    print("[train] q90", flush=True)
    m_q90 = quantile(0.9)

    print("[train] frontpage classifier", flush=True)
    m_fp = lgb.train(
        {**common, "objective": "binary", "metric": "auc"},
        lgb.Dataset(Xtr, label=y_fp[train_idx]),
        num_boost_round=500,
        valid_sets=[lgb.Dataset(Xva, label=y_fp[val_idx])],
        callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)],
    )

    raw_fp = m_fp.predict(Xho)
    iso = IsotonicRegression(out_of_bounds="clip").fit(m_fp.predict(Xva), y_fp[val_idx])
    cal_fp = iso.predict(raw_fp)

    pred_log = m_median.predict(Xho)

    sp = float(spearmanr(yho_log, pred_log).statistic)
    mae = float(np.mean(np.abs(yho_log - pred_log)))
    auc = float(roc_auc_score(yho_fp, cal_fp)) if len(set(yho_fp)) == 2 else float("nan")
    brier = float(brier_score_loss(yho_fp, cal_fp))
    # P@K=30 — top-30 predicted log scores; what fraction were actual front-page hits?
    if len(yho_log) >= 30:
        top30 = np.argsort(-pred_log)[:30]
        p_at_30 = float(np.mean(yho_fp[top30]))
    else:
        p_at_30 = float("nan")

    print(f"[eval] spearman={sp:.4f} mae={mae:.4f} auc={auc:.4f} brier={brier:.4f} p@30={p_at_30:.4f}", flush=True)

    return {
        "models": {"median": m_median, "q10": m_q10, "q90": m_q90, "frontpage": m_fp},
        "iso": iso,
        "metrics": {
            "spearman_log_score": sp,
            "mae_log_score": mae,
            "auc_frontpage": auc,
            "brier_frontpage": brier,
            "precision_at_30": p_at_30,
        },
        "split_kind": split_kind,
    }


def export_onnx(result: dict[str, Any], corpus_size: int, viral_centroid: np.ndarray | None = None):
    import lightgbm as lgb
    from onnxmltools import convert_lightgbm
    from onnxmltools.convert.common.data_types import FloatTensorType
    from skl2onnx.common.data_types import FloatTensorType as Skl2FT  # type: ignore
    initial_type = [("input", FloatTensorType([None, len(FEATURE_NAMES)]))]
    artifacts = [
        ("v1_regressor",   result["models"]["median"]),
        ("v1_quantile_10", result["models"]["q10"]),
        ("v1_quantile_90", result["models"]["q90"]),
        ("v1_frontpage",   result["models"]["frontpage"]),
    ]
    for name, mdl in artifacts:
        onnx_model = convert_lightgbm(mdl, initial_types=initial_type, target_opset=15)
        (MODEL_DIR / f"{name}.onnx").write_bytes(onnx_model.SerializeToString())
        print(f"[onnx] wrote {name}.onnx", flush=True)

    # Save raw LightGBM .txt dumps too — m2cgen-from-disk doesn't need to
    # re-run training, and any future format export (treelite, etc.) reads
    # straight from these.
    for name, mdl in artifacts:
        booster = mdl.booster_ if hasattr(mdl, "booster_") else mdl
        booster.save_model(str(MODEL_DIR / f"{name}.lgbm.txt"))
        print(f"[lgbm] wrote {name}.lgbm.txt", flush=True)

    # Persist metrics + features schema BEFORE m2cgen so a JS-export failure
    # (m2cgen has its own LightGBM-version sensitivity) doesn't lose them.
    iso = result["iso"]
    schema = {
        "feature_names": FEATURE_NAMES,
        "model_version": f"lgbm_v1_{datetime.utcnow().date().isoformat()}",
        "viral_direction_centroid": (viral_centroid.tolist() if viral_centroid is not None else None),
        "isotonic_x": list(map(float, iso.X_thresholds_.tolist())),
        "isotonic_y": list(map(float, iso.y_thresholds_.tolist())),
    }
    (MODEL_DIR / "v1_features.json").write_text(json.dumps(schema, indent=2))
    metrics = {
        "model_version": schema["model_version"],
        "trained_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
        "corpus_size": corpus_size,
        "split": {"kind": result["split_kind"], "train_until": TRAIN_UNTIL.isoformat(), "val_until": VAL_UNTIL.isoformat()},
        "metrics": result["metrics"],
        "notes": "Trained via scripts/hackernews/train_predictor.py. kNN-derived features computed locally via brute-force chunked numpy kNN over the entire corpus, time-causal (neighbor.time < candidate.time) since v2.",
    }
    (MODEL_DIR / "v1_metrics.json").write_text(json.dumps(metrics, indent=2))
    print(f"[meta] wrote v1_features.json + v1_metrics.json", flush=True)

    # m2cgen JS export — pure-JS evaluator, zero deps. m2cgen needs the
    # sklearn-compatible wrapper, but lgb.train() returns a raw Booster.
    # Re-wrap each Booster so m2cgen can introspect it.
    try:
        import m2cgen as m2c
    except ImportError:
        print("[m2cgen] m2cgen not installed, skipping JS export", flush=True)
        m2c = None
    if m2c is not None:
        # m2cgen builds nested ternary expressions for tree branches; with 500
        # boost rounds × deep trees this can hit Python's default recursion
        # limit of 1000 (mainly the quantile heads, which keep more trees than
        # the median because their losses are harder to early-stop on).
        sys.setrecursionlimit(200000)
        for name, mdl in artifacts:
            try:
                if name == "v1_frontpage":
                    wrapped = lgb.LGBMClassifier()
                    wrapped._n_classes = 2
                else:
                    wrapped = lgb.LGBMRegressor()
                    wrapped._n_classes = 1
                booster = mdl if not hasattr(mdl, "booster_") else mdl.booster_
                wrapped._Booster = booster
                wrapped.fitted_ = True
                wrapped._n_features = booster.num_feature()
                try:
                    obj = booster.dump_model().get("objective", "regression")
                except Exception:
                    obj = "regression"
                wrapped._objective = obj
                js = m2c.export_to_javascript(wrapped, function_name=f"{name}_score")
                # m2cgen emits `var`; the frontend's ESLint config bans
                # var (no-var). Prepend a disable so CI lint passes
                # without us hand-patching every release.
                js = "/* eslint-disable */\n" + js
                # m2cgen emits a bare `function name(...)` — TS/ESM imports
                # need a named export. Append it.
                js = js.rstrip() + f"\n\nexport {{ {name}_score }};\n"
                (MODEL_DIR / f"{name}.js").write_text(js)
                print(f"[m2cgen] wrote {name}.js ({len(js):,} bytes)", flush=True)
            except Exception as e:
                print(f"[m2cgen] {name} FAILED: {e}", flush=True)


def main() -> int:
    t0 = time.time()
    print(f"[train] starting at {datetime.utcnow().isoformat()}", flush=True)
    rows, M = fetch_corpus()
    print(f"[train] fetched {len(rows)} rows ({time.time() - t0:.1f}s)", flush=True)
    train_idx, _, _ = chrono_split(rows)
    if len(train_idx) < 1000:
        # Pre-2025 corpus too small — fall back to all rows so the file isn't empty.
        train_idx = list(range(len(rows)))
    export_domain_lookups(rows, train_idx)
    vd_proj, vd_centroid = viral_direction(M, rows, train_idx)
    X = compute_features(rows, M, train_idx=train_idx, vd_proj=vd_proj)
    print(f"[train] features ready, shape={X.shape}", flush=True)
    result = train(rows, X)
    export_onnx(result, len(rows), vd_centroid)
    print(f"[train] DONE in {time.time() - t0:.1f}s", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
