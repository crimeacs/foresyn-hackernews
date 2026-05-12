"""Embed hn_items.title via Gemini Flash text-embedding (gemini-embedding-001,
3072 dims) and upsert into hn_item_embeddings as halfvec(3072).

Iterates the items table by ascending id with a *persistent cursor* — never
re-queries the same prefix. Skips items already embedded. Idempotent.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import sys
import time
from typing import Any

import aiohttp
from supabase import create_client

API_KEY = os.environ["GEMINI_API_KEY"]
SUPA_URL = os.environ["SUPABASE_URL"]
SUPA_KEY = os.environ["SUPABASE_SERVICE_KEY"]
MODEL = "gemini-embedding-001"
URL = f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:embedContent?key={API_KEY}"

CONCURRENCY = int(os.environ.get("EMBED_CONCURRENCY", "20"))
BATCH = int(os.environ.get("EMBED_BATCH", "300"))
TARGET_RPM = int(os.environ.get("EMBED_RPM", "1200"))
PAGE = int(os.environ.get("EMBED_PAGE", "1000"))


def text_for(row: dict[str, Any]) -> str:
    return f"{row.get('title') or ''}\n{(row.get('body') or '')[:200]}".strip()


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


async def embed_one(session: aiohttp.ClientSession, text: str) -> list[float] | None:
    body = {"model": f"models/{MODEL}", "content": {"parts": [{"text": text}]}, "taskType": "RETRIEVAL_DOCUMENT"}
    for attempt in range(4):
        try:
            async with session.post(URL, json=body, timeout=aiohttp.ClientTimeout(total=30)) as r:
                if r.status == 429:
                    await asyncio.sleep(2 + attempt * 2)
                    continue
                if r.status >= 500:
                    await asyncio.sleep(1 + attempt)
                    continue
                if r.status != 200:
                    txt = await r.text()
                    print(f"[embed] HTTP {r.status}: {txt[:200]}", flush=True)
                    return None
                data = await r.json()
                v = (data.get("embedding") or {}).get("values")
                if not v or len(v) != 3072:
                    return None
                return v
        except Exception as e:
            if attempt == 3:
                print(f"[embed] err: {e}", flush=True)
                return None
            await asyncio.sleep(0.5 + attempt)
    return None


def vector_literal(v: list[float]) -> str:
    return "[" + ",".join(f"{x:.5g}" for x in v) + "]"


async def main() -> int:
    sb = create_client(SUPA_URL, SUPA_KEY)
    cursor = -1  # next query: id > cursor
    flushed_total = 0
    seen_total = 0
    started = time.time()

    while True:
        chunk = (
            sb.table("hn_items")
            .select("id, title, body")
            .gt("id", cursor)
            .order("id")
            .limit(PAGE)
            .execute()
        )
        rows = chunk.data or []
        if not rows:
            print(f"[embed] cursor advanced past last id; DONE", flush=True)
            break
        ids = [r["id"] for r in rows]
        cursor = max(ids)  # advance always — never re-query the same prefix
        seen_total += len(rows)

        existing = (
            sb.table("hn_item_embeddings")
            .select("item_id")
            .in_("item_id", ids)
            .execute()
        )
        have = {r["item_id"] for r in (existing.data or [])}
        todo = [r for r in rows if r["id"] not in have]
        print(
            f"[embed] cursor->{cursor} chunk={len(rows)} todo={len(todo)} (already_embedded={len(rows) - len(todo)})",
            flush=True,
        )
        if not todo:
            continue

        sem = asyncio.Semaphore(CONCURRENCY)
        results: list[dict] = []
        async with aiohttp.ClientSession() as session:
            async def task(row: dict[str, Any]):
                async with sem:
                    text = text_for(row)
                    if not text:
                        return
                    v = await embed_one(session, text)
                    if v is None:
                        return
                    results.append(
                        {
                            "item_id": row["id"],
                            "embedding": vector_literal(v),
                            "embedded_text": text[:500],
                            "content_hash": content_hash(text),
                            "model": MODEL,
                        }
                    )
                    await asyncio.sleep(60.0 / TARGET_RPM)

            await asyncio.gather(*[task(r) for r in todo])

        for i in range(0, len(results), BATCH):
            sub = results[i : i + BATCH]
            ok = False
            for retry in range(8):
                try:
                    sb.table("hn_item_embeddings").upsert(sub, on_conflict="item_id").execute()
                    ok = True
                    break
                except Exception as e:
                    print(f"[embed] upsert retry {retry}: {e}", flush=True)
                    time.sleep(3 + retry * 3)
            if not ok:
                # Skip this batch — keep going so a transient timeout doesn't lose
                # the rest of the run. Skipped items will be picked up on next pass.
                print(f"[embed] dropping batch of {len(sub)} after 8 retries", flush=True)
                continue
            flushed_total += len(sub)
            elapsed = time.time() - started
            rate = flushed_total / elapsed if elapsed else 0
            print(
                f"[embed] flushed={len(sub)} total={flushed_total} seen={seen_total} rate={rate:.1f}/s elapsed={elapsed:.0f}s",
                flush=True,
            )

    print(f"[embed] DONE flushed_total={flushed_total} seen_total={seen_total}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
