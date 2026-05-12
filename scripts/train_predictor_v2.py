"""V2 trainer — open-index 755K corpus + GTE-L 1024-dim embeddings + viral_direction.

Differences from train_predictor.py (v1):
- Corpus + embeddings come from local parquet, not Postgres (faster at 755K)
- Embedding dim 1024 (GTE-L) not 3072 (Gemini)
- Adds `viral_direction` as 33rd feature (cosine of row's embedding with the
  centroid difference of high-score vs low-score *training* embeddings)
- Outputs to v2_*.{onnx,js,lgbm.txt} alongside v1 so we can A/B in production

Run:
  ITEMS_PARQUET=/tmp/hn_filtered.parquet \
  EMB_PARQUET=/tmp/hn_embeddings.parquet \
  python3 scripts/hackernews/train_predictor_v2.py

Reuses fetcher pieces from train_predictor.py for ONNX/m2cgen export.
"""
from __future__ import annotations
import json, math, os, sys, time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse
import numpy as np
import pandas as pd

ITEMS_PARQUET = os.environ.get("ITEMS_PARQUET", "/tmp/hn_filtered.parquet")
EMB_PARQUET = os.environ.get("EMB_PARQUET", "/tmp/hn_embeddings.parquet")
EMBED_DIM = int(os.environ.get("EMBED_DIM", "1024"))
MODEL_VERSION_TAG = os.environ.get("MODEL_VERSION", "v2")

ROOT = Path(__file__).resolve().parent.parent.parent
MODEL_DIR = ROOT / "frontend" / "src" / "lib" / "hackernews" / "model"
MODEL_DIR.mkdir(parents=True, exist_ok=True)

TRAIN_UNTIL = datetime(2025, 7, 1)
VAL_UNTIL = datetime(2025, 12, 1)
VIRAL_HIGH = 100
VIRAL_LOW = 10  # score>=5 corpus → can't use score<=2 like the 30K experiment

FEATURE_NAMES = [
    "nbr_count", "nbr_score_p10", "nbr_score_p50", "nbr_score_p90",
    "nbr_score_max", "nbr_score_mean", "nbr_density", "nbr_recency_mean_days",
    "nbr_frontpage_rate", "nbr_count_above_100",
    "hour_sin", "hour_cos", "dow_sin", "dow_cos", "is_weekend",
    "domain_log_count", "domain_mean_log_score",
    "is_github", "is_arxiv", "is_youtube", "is_blog_heuristic", "has_url",
    "title_len_chars", "title_len_words", "has_question_mark",
    "has_show_hn", "has_ask_hn", "has_colon", "starts_with_year",
    "all_caps_ratio", "digit_ratio", "has_brackets",
    "viral_direction",  # 33rd feature, new in v2
]


# ─── data ───────────────────────────────────────────────────────────────
def domain_of(url):
    if not url: return ""
    try: return (urlparse(url).hostname or "").lower().replace("www.","")
    except Exception: return ""


def load_corpus():
    print(f"[load] {ITEMS_PARQUET}", flush=True)
    items = pd.read_parquet(ITEMS_PARQUET)
    print(f"[load] {EMB_PARQUET}", flush=True)
    embs = pd.read_parquet(EMB_PARQUET)
    print(f"[load] items={len(items):,}  embeddings={len(embs):,}", flush=True)

    items["domain"] = items["url"].fillna("").apply(domain_of)
    if hasattr(items["time"].iloc[0], "to_pydatetime"):
        items["time"] = pd.to_datetime(items["time"])
    items = items.set_index("id")

    embs = embs.set_index("id")
    common = items.index.intersection(embs.index)
    items = items.loc[common].reset_index()
    embs = embs.loc[common].reset_index()
    n = len(items)
    print(f"[load] joined: {n:,}", flush=True)

    M = np.vstack(embs["embedding"].apply(np.asarray).values).astype(np.float32)
    norms = np.linalg.norm(M, axis=1, keepdims=True); norms[norms == 0] = 1
    M = M / norms
    if M.shape[1] != EMBED_DIM:
        raise RuntimeError(f"expected embed dim {EMBED_DIM}, got {M.shape[1]}")

    rows = []
    for r in items.itertuples(index=False):
        rows.append({
            "id": int(r.id),
            "title": r.title or "",
            "url": r.url or "",
            "body": (r.text or "")[:500],
            "domain": r.domain,
            "score": int(r.score),
            "descendants": int(r.descendants),
            "time": r.time.isoformat() if hasattr(r.time, "isoformat") else str(r.time),
        })
    return rows, M


def chrono_split(rows):
    train, val, hold = [], [], []
    for i, r in enumerate(rows):
        try: t = datetime.fromisoformat(r["time"].replace("Z","+00:00")).replace(tzinfo=None)
        except Exception: continue
        if t < TRAIN_UNTIL: train.append(i)
        elif t < VAL_UNTIL: val.append(i)
        else: hold.append(i)
    return train, val, hold


# ─── features ────────────────────────────────────────────────────────────
def time_features(ts):
    h, dow = ts.hour, ts.weekday()
    TWO_PI = 2*math.pi
    return {
        "hour_sin": math.sin(TWO_PI*h/24), "hour_cos": math.cos(TWO_PI*h/24),
        "dow_sin": math.sin(TWO_PI*dow/7), "dow_cos": math.cos(TWO_PI*dow/7),
        "is_weekend": 1.0 if dow in (5,6) else 0.0,
    }


def title_features(title, url):
    t = title or ""; lower = t.lower(); words = t.split()
    letters = "".join(c for c in t if c.isalpha())
    upper = "".join(c for c in t if c.isupper())
    digits = "".join(c for c in t if c.isdigit())
    host = domain_of(url)
    return {
        "is_github": 1.0 if host == "github.com" else 0.0,
        "is_arxiv": 1.0 if host == "arxiv.org" else 0.0,
        "is_youtube": 1.0 if host in ("youtube.com","youtu.be") else 0.0,
        "is_blog_heuristic": 1.0 if host and any(s in host for s in ("substack.com","medium.com","wordpress.com",".blog")) else 0.0,
        "has_url": 1.0 if url else 0.0,
        "title_len_chars": float(len(t)), "title_len_words": float(len(words)),
        "has_question_mark": 1.0 if "?" in t else 0.0,
        "has_show_hn": 1.0 if lower.startswith("show hn") else 0.0,
        "has_ask_hn": 1.0 if lower.startswith("ask hn") else 0.0,
        "has_colon": 1.0 if ":" in t else 0.0,
        "starts_with_year": 1.0 if (len(t)>=4 and t[:4].isdigit() and 1900<=int(t[:4])<=2100) else 0.0,
        "all_caps_ratio": (len(upper)/max(1,len(letters))) if letters else 0.0,
        "digit_ratio": (len(digits)/max(1,len(t))) if t else 0.0,
        "has_brackets": 1.0 if ("[" in t or "]" in t) else 0.0,
    }


def viral_direction(M, rows, train_idx):
    """Centroid difference of high vs low scoring train embeddings, projected
    onto each row. Single scalar per row."""
    train_idx = np.array(train_idx)
    scores = np.array([rows[i]["score"] for i in train_idx])
    high_idx = train_idx[scores >= VIRAL_HIGH]
    low_idx = train_idx[scores <= VIRAL_LOW]
    print(f"[viral] high(score>={VIRAL_HIGH}): {len(high_idx)}  low(score<={VIRAL_LOW}): {len(low_idx)}", flush=True)
    if len(high_idx) < 50 or len(low_idx) < 50:
        print("[viral] insufficient pos/neg cohort, returning zeros", flush=True)
        return np.zeros(len(rows), dtype=np.float32), None
    centroid = M[high_idx].mean(axis=0) - M[low_idx].mean(axis=0)
    centroid /= max(1e-12, float(np.linalg.norm(centroid)))
    proj = (M @ centroid).astype(np.float32)
    print(f"[viral] direction range=[{proj.min():.3f},{proj.max():.3f}] mean={proj.mean():.3f} std={proj.std():.3f}", flush=True)
    return proj, centroid


def chunked_knn(M, k):
    """Faiss IVF for n>=200K, FlatIP for smaller."""
    import faiss
    n, d = M.shape
    if n >= 200_000:
        nlist = max(64, int(math.sqrt(n)))
        print(f"[knn] faiss IVFFlat n={n} d={d} nlist={nlist}", flush=True)
        quantizer = faiss.IndexFlatIP(d)
        index = faiss.IndexIVFFlat(quantizer, d, nlist, faiss.METRIC_INNER_PRODUCT)
        index.train(M)
        index.add(M)
        index.nprobe = 32
    else:
        print(f"[knn] faiss FlatIP n={n} d={d}", flush=True)
        index = faiss.IndexFlatIP(d); index.add(M)

    BLOCK = 2048
    labels = np.zeros((n, k), dtype=np.int32)
    sims = np.zeros((n, k), dtype=np.float32)
    t0 = time.time()
    for start in range(0, n, BLOCK):
        end = min(start + BLOCK, n)
        D, I = index.search(M[start:end], k)
        labels[start:end] = I
        sims[start:end] = D
        if start % (BLOCK * 8) == 0:
            elapsed = time.time() - t0
            eta = elapsed / max(1, end) * (n - end)
            print(f"[knn] {end}/{n}  {elapsed:.0f}s  eta={eta:.0f}s", flush=True)
    return labels, 1.0 - sims  # distance = 1 - cosine


def export_domain_lookups(rows, train_idx):
    counts, score_sum = {}, {}
    for i in train_idx:
        d = (rows[i].get("domain") or "").lower()
        if d:
            counts[d] = counts.get(d, 0) + 1
            score_sum[d] = score_sum.get(d, 0.0) + math.log1p(max(0, rows[i]["score"]))
    mean_log = {d: score_sum[d]/counts[d] for d in counts}
    TOP_N = int(os.environ.get("DOMAIN_TOP_N", "10000"))
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:TOP_N]
    counts_top = {k: v for k, v in top}
    mean_top = {k: mean_log[k] for k, _ in top}
    print(f"[domain] top {len(counts_top)} of {len(counts)} unique", flush=True)
    (MODEL_DIR / f"{MODEL_VERSION_TAG}_domain_counts.json").write_text(json.dumps(counts_top))
    (MODEL_DIR / f"{MODEL_VERSION_TAG}_domain_mean_log_score.json").write_text(json.dumps(mean_top, separators=(",",":")))
    return counts, mean_log


def compute_features(rows, M, train_idx, vd_proj):
    print(f"[feat] computing for {len(rows)} rows", flush=True)
    K = 200
    labels, dists = chunked_knn(M, K)

    parsed_t = [None]*len(rows)
    for i, r in enumerate(rows):
        try: parsed_t[i] = datetime.fromisoformat(r["time"].replace("Z","+00:00"))
        except Exception: pass

    counts, mean_log = {}, {}
    for i in train_idx:
        d = (rows[i].get("domain") or "").lower()
        if d:
            counts[d] = counts.get(d, 0) + 1
            mean_log[d] = mean_log.get(d, 0.0) + math.log1p(max(0, rows[i]["score"]))
    mean_log = {d: mean_log[d]/counts[d] for d in counts}

    feat = np.zeros((len(rows), len(FEATURE_NAMES)), dtype=np.float32)
    short = 0
    for i, row in enumerate(rows):
        my_t = parsed_t[i]
        ne_idx, ne_dists = [], []
        for j, dij in zip(labels[i], dists[i]):
            if j == i: continue
            nt = parsed_t[j]
            if my_t is not None and nt is not None and nt >= my_t: continue
            ne_idx.append(int(j)); ne_dists.append(float(dij))
            if len(ne_idx) >= 50: break
        if not ne_idx: continue
        if len(ne_idx) < 30: short += 1

        ne_scores = np.array([rows[j]["score"] for j in ne_idx], dtype=np.float32)
        ne_log = np.log1p(np.maximum(0, ne_scores))
        ne_log_sorted = np.sort(ne_log)
        cosines = 1.0 - np.array(ne_dists, dtype=np.float32)
        ne_times = []
        for j in ne_idx:
            t = parsed_t[j]
            if t is None or my_t is None: ne_times.append(365.0)
            else: ne_times.append(max(0.0, (my_t - t).total_seconds()/86400))
        fp_hits = sum(1 for j in ne_idx if rows[j]["score"] >= 100 or rows[j]["descendants"] >= 50)
        above100 = sum(1 for j in ne_idx if rows[j]["score"] >= 100)

        ts = my_t if my_t is not None else datetime.fromisoformat("2024-01-01T00:00:00+00:00")
        d = (row.get("domain") or "").lower()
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
            "domain_log_count": math.log1p(counts.get(d, 0)),
            "domain_mean_log_score": mean_log.get(d, 0.0),
            **time_features(ts),
            **title_features(row.get("title") or "", row.get("url")),
            "viral_direction": float(vd_proj[i]),
        }
        for k, name in enumerate(FEATURE_NAMES):
            feat[i, k] = f[name]

    if short: print(f"[feat] {short} rows had <30 time-causal neighbors", flush=True)
    return feat


# ─── train ───────────────────────────────────────────────────────────────
def train(rows, X):
    import lightgbm as lgb
    from scipy.stats import spearmanr
    from sklearn.metrics import roc_auc_score, brier_score_loss
    from sklearn.isotonic import IsotonicRegression

    y_log = np.log1p(np.maximum(0, np.array([r["score"] for r in rows], dtype=np.float64)))
    y_fp = np.array([1 if r["score"] >= 100 else 0 for r in rows], dtype=np.int32)

    train_idx, val_idx, hold_idx = chrono_split(rows)
    print(f"[split] train={len(train_idx)} val={len(val_idx)} hold={len(hold_idx)}", flush=True)
    if len(hold_idx) < 200:
        rng = np.random.default_rng(0)
        all_idx = np.arange(len(rows)); rng.shuffle(all_idx)
        n_tr = int(0.7*len(all_idx)); n_va = int(0.15*len(all_idx))
        train_idx = all_idx[:n_tr].tolist()
        val_idx = all_idx[n_tr:n_tr+n_va].tolist()
        hold_idx = all_idx[n_tr+n_va:].tolist()
        split_kind = "random"
    else: split_kind = "chronological"

    Xtr, ytr = X[train_idx], y_log[train_idx]
    Xva, yva = X[val_idx], y_log[val_idx]
    Xho, yho = X[hold_idx], y_log[hold_idx]
    yho_fp = y_fp[hold_idx]

    common = dict(learning_rate=0.05, num_leaves=63, min_data_in_leaf=20,
                  feature_fraction=0.9, bagging_fraction=0.9, bagging_freq=5,
                  verbose=-1, num_threads=1)

    print("[train] median", flush=True)
    m_med = lgb.train({**common, "objective":"regression", "metric":"mae"},
                      lgb.Dataset(Xtr, label=ytr), num_boost_round=500,
                      valid_sets=[lgb.Dataset(Xva, label=yva)],
                      callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)])
    def quant(a):
        return lgb.train({**common, "objective":"quantile", "alpha":a, "metric":"quantile"},
                         lgb.Dataset(Xtr, label=ytr), num_boost_round=500,
                         valid_sets=[lgb.Dataset(Xva, label=yva)],
                         callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)])
    print("[train] q10", flush=True); m_q10 = quant(0.1)
    print("[train] q90", flush=True); m_q90 = quant(0.9)
    print("[train] frontpage", flush=True)
    m_fp = lgb.train({**common, "objective":"binary", "metric":"auc"},
                     lgb.Dataset(Xtr, label=y_fp[train_idx]), num_boost_round=500,
                     valid_sets=[lgb.Dataset(Xva, label=y_fp[val_idx])],
                     callbacks=[lgb.early_stopping(30), lgb.log_evaluation(0)])

    raw_fp = m_fp.predict(Xho)
    iso = IsotonicRegression(out_of_bounds="clip").fit(m_fp.predict(Xva), y_fp[val_idx])
    cal_fp = iso.predict(raw_fp)
    pred = m_med.predict(Xho)
    sp = float(spearmanr(yho, pred).statistic)
    mae = float(np.mean(np.abs(yho - pred)))
    auc = float(roc_auc_score(yho_fp, cal_fp)) if len(set(yho_fp))==2 else float("nan")
    brier = float(brier_score_loss(yho_fp, cal_fp))
    p30 = float(np.mean(yho_fp[np.argsort(-pred)[:30]])) if len(yho)>=30 else float("nan")
    print(f"[eval] sp={sp:.4f} mae={mae:.4f} auc={auc:.4f} brier={brier:.4f} p@30={p30:.4f}", flush=True)
    return {
        "models": {"median": m_med, "q10": m_q10, "q90": m_q90, "frontpage": m_fp},
        "iso": iso,
        "metrics": {"spearman_log_score": sp, "mae_log_score": mae,
                    "auc_frontpage": auc, "brier_frontpage": brier,
                    "precision_at_30": p30},
        "split_kind": split_kind,
    }


# ─── export ──────────────────────────────────────────────────────────────
def export(result, n_corpus, viral_centroid):
    import lightgbm as lgb
    from onnxmltools import convert_lightgbm
    from onnxmltools.convert.common.data_types import FloatTensorType
    initial = [("input", FloatTensorType([None, len(FEATURE_NAMES)]))]
    artifacts = [
        (f"{MODEL_VERSION_TAG}_regressor",   result["models"]["median"]),
        (f"{MODEL_VERSION_TAG}_quantile_10", result["models"]["q10"]),
        (f"{MODEL_VERSION_TAG}_quantile_90", result["models"]["q90"]),
        (f"{MODEL_VERSION_TAG}_frontpage",   result["models"]["frontpage"]),
    ]
    for name, mdl in artifacts:
        onnx_model = convert_lightgbm(mdl, initial_types=initial, target_opset=15)
        (MODEL_DIR / f"{name}.onnx").write_bytes(onnx_model.SerializeToString())
        print(f"[onnx] {name}.onnx", flush=True)
        booster = mdl.booster_ if hasattr(mdl, "booster_") else mdl
        booster.save_model(str(MODEL_DIR / f"{name}.lgbm.txt"))

    iso = result["iso"]
    schema = {
        "feature_names": FEATURE_NAMES,
        "model_version": f"lgbm_{MODEL_VERSION_TAG}_{datetime.utcnow().date().isoformat()}",
        "embedding_model": "Alibaba-NLP/gte-large-en-v1.5",
        "embedding_dim": EMBED_DIM,
        "viral_direction_centroid": (viral_centroid.tolist() if viral_centroid is not None else None),
        "isotonic_x": list(map(float, iso.X_thresholds_.tolist())),
        "isotonic_y": list(map(float, iso.y_thresholds_.tolist())),
    }
    (MODEL_DIR / f"{MODEL_VERSION_TAG}_features.json").write_text(json.dumps(schema, indent=2))
    metrics = {
        "model_version": schema["model_version"],
        "trained_at": datetime.utcnow().isoformat(timespec="seconds")+"Z",
        "corpus_size": n_corpus,
        "split": {"kind": result["split_kind"], "train_until": TRAIN_UNTIL.isoformat(),
                  "val_until": VAL_UNTIL.isoformat()},
        "metrics": result["metrics"],
        "notes": "v2 — open-index 755K corpus, GTE-L 1024-dim, viral_direction added.",
    }
    (MODEL_DIR / f"{MODEL_VERSION_TAG}_metrics.json").write_text(json.dumps(metrics, indent=2))
    print(f"[meta] wrote {MODEL_VERSION_TAG}_features.json + {MODEL_VERSION_TAG}_metrics.json", flush=True)

    try: import m2cgen as m2c
    except ImportError:
        print("[m2cgen] missing, skipping", flush=True)
        return
    sys.setrecursionlimit(200000)
    for name, mdl in artifacts:
        try:
            wrapped = lgb.LGBMClassifier() if name.endswith("_frontpage") else lgb.LGBMRegressor()
            wrapped._n_classes = 2 if name.endswith("_frontpage") else 1
            booster = mdl if not hasattr(mdl, "booster_") else mdl.booster_
            wrapped._Booster = booster
            wrapped.fitted_ = True
            wrapped._n_features = booster.num_feature()
            obj = booster.dump_model().get("objective", "regression")
            wrapped._objective = obj
            js = m2c.export_to_javascript(wrapped, function_name=f"{name}_score")
            js = "/* eslint-disable */\n" + js.rstrip() + f"\n\nexport {{ {name}_score }};\n"
            (MODEL_DIR / f"{name}.js").write_text(js)
            print(f"[m2cgen] {name}.js ({len(js):,} bytes)", flush=True)
        except Exception as e:
            print(f"[m2cgen] {name} FAILED: {e}", flush=True)


def main():
    t0 = time.time()
    rows, M = load_corpus()
    train_idx, _, _ = chrono_split(rows)
    print(f"[split] train_idx size={len(train_idx)}", flush=True)
    if len(train_idx) < 1000: train_idx = list(range(len(rows)))
    export_domain_lookups(rows, train_idx)
    vd_proj, vd_centroid = viral_direction(M, rows, train_idx)

    # Cache the (n,33) feature matrix to disk so a crash mid-train doesn't
    # require a fresh ~20m kNN rebuild. Small file (~99 MB at 755K × 33 f32).
    cache_path = "/tmp/hn_v2_features.npz"
    if os.path.exists(cache_path) and os.environ.get("FEAT_CACHE", "1") != "0":
        z = np.load(cache_path)
        if z["X"].shape == (len(rows), len(FEATURE_NAMES)):
            print(f"[feat] loaded cached features from {cache_path}", flush=True)
            X = z["X"]
        else:
            print(f"[feat] cache shape mismatch, recomputing", flush=True)
            X = compute_features(rows, M, train_idx, vd_proj)
            np.savez(cache_path, X=X)
    else:
        X = compute_features(rows, M, train_idx, vd_proj)
        np.savez(cache_path, X=X)
        print(f"[feat] cached to {cache_path}", flush=True)
    print(f"[train] features ready, shape={X.shape}", flush=True)
    result = train(rows, X)
    export(result, len(rows), vd_centroid)
    print(f"[train] DONE in {(time.time()-t0)/60:.1f} min", flush=True)


if __name__ == "__main__":
    main()
