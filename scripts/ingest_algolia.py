"""Ingest HN stories from the Algolia HN search API into Supabase hn_items.

Public, no-auth, 1000 hits/page, paginated. We sweep monthly windows for the
configured date range, taking the top-K by points per window to keep the
corpus quality high without overflowing the 1000-hit page cap. Filters out
in-flight scoring (created_at within last 48h) and items with no title.
"""

from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import requests
from supabase import create_client, Client

ALGOLIA = "https://hn.algolia.com/api/v1/search"
SUPA_URL = os.environ["SUPABASE_URL"]
SUPA_KEY = os.environ["SUPABASE_SERVICE_KEY"]

START = datetime.fromisoformat(os.environ.get("INGEST_START", "2023-01-01")).replace(tzinfo=timezone.utc)
END = datetime.fromisoformat(os.environ["INGEST_END"]).replace(tzinfo=timezone.utc) if os.environ.get("INGEST_END") else (datetime.now(timezone.utc) - timedelta(hours=48))
WINDOW_DAYS = int(os.environ.get("WINDOW_DAYS", "30"))
HITS_PER_PAGE = 1000
PAGES_PER_WINDOW = int(os.environ.get("PAGES_PER_WINDOW", "5"))  # 5K hits/window
MIN_POINTS = int(os.environ.get("MIN_POINTS", "2"))


def derive_domain(url: str | None) -> str | None:
    if not url:
        return None
    try:
        host = urlparse(url).hostname or ""
        return host.lower().lstrip("www.")
    except Exception:
        return None


def title_features(title: str) -> dict:
    t = title or ""
    words = t.split()
    return {
        "title_len_chars": len(t),
        "title_len_words": len(words),
        "has_question": "?" in t,
        "has_show_prefix": t.lower().startswith("show hn"),
        "has_ask_prefix": t.lower().startswith("ask hn"),
    }


def fetch_page(numeric_filters: str, page: int) -> dict:
    for attempt in range(4):
        try:
            r = requests.get(
                ALGOLIA,
                params={
                    "tags": "story",
                    "hitsPerPage": HITS_PER_PAGE,
                    "page": page,
                    "numericFilters": numeric_filters,
                },
                timeout=30,
            )
            r.raise_for_status()
            return r.json()
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(1.5 ** attempt)


def to_row(hit: dict) -> dict | None:
    title = hit.get("title")
    if not title:
        return None
    obj_id = hit.get("objectID") or hit.get("story_id")
    if not obj_id:
        return None
    try:
        item_id = int(obj_id)
    except (TypeError, ValueError):
        return None
    created_i = hit.get("created_at_i")
    if not created_i:
        return None
    posted_at = datetime.fromtimestamp(int(created_i), tz=timezone.utc)
    url = hit.get("url")
    domain = derive_domain(url)
    feats = title_features(title)
    return {
        "id": item_id,
        "type": "story",
        "by": hit.get("author"),
        "title": title,
        "url": url,
        "domain": domain,
        "body": None,
        "score": int(hit.get("points") or 0),
        "descendants": int(hit.get("num_comments") or 0),
        "time": posted_at.isoformat(),
        "time_dow": posted_at.weekday(),
        "time_hour_utc": posted_at.hour,
        "title_len_chars": feats["title_len_chars"],
        "title_len_words": feats["title_len_words"],
        "has_question": feats["has_question"],
        "has_show_prefix": feats["has_show_prefix"],
        "has_ask_prefix": feats["has_ask_prefix"],
        "source": "algolia",
    }


def main() -> int:
    sb: Client = create_client(SUPA_URL, SUPA_KEY)
    cursor = START
    batch: list[dict] = []
    total_inserted = 0
    total_seen = 0
    seen_ids: set[int] = set()

    while cursor < END:
        window_end = min(cursor + timedelta(days=WINDOW_DAYS), END)
        nf = (
            f"created_at_i>={int(cursor.timestamp())},"
            f"created_at_i<{int(window_end.timestamp())},"
            f"points>={MIN_POINTS}"
        )
        for page in range(PAGES_PER_WINDOW):
            data = fetch_page(nf, page)
            hits = data.get("hits") or []
            if not hits:
                break
            for h in hits:
                row = to_row(h)
                if row is None:
                    continue
                if row["id"] in seen_ids:
                    continue
                seen_ids.add(row["id"])
                batch.append(row)
                total_seen += 1
            print(
                f"[ingest] window {cursor.date()}..{window_end.date()} "
                f"page={page} got={len(hits)} buffered={len(batch)} total_seen={total_seen}",
                flush=True,
            )
            if (data.get("page") or 0) + 1 >= (data.get("nbPages") or 0):
                break
            time.sleep(0.05)
        if len(batch) >= 1000:
            r = sb.table("hn_items").upsert(batch, on_conflict="id").execute()
            total_inserted += len(batch)
            print(f"[ingest] flushed batch of {len(batch)} (total_inserted={total_inserted})", flush=True)
            batch = []
        cursor = window_end

    if batch:
        sb.table("hn_items").upsert(batch, on_conflict="id").execute()
        total_inserted += len(batch)
        print(f"[ingest] flushed final batch of {len(batch)} (total_inserted={total_inserted})", flush=True)

    print(f"[ingest] DONE total_inserted={total_inserted} total_seen={total_seen}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
