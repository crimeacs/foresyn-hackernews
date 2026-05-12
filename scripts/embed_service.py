"""Tiny FastAPI service exposing GTE-L (1024-dim) embeddings.

Deploys to Fleet (or any agent box). predict.ts hits this for query-time
embedding so corpus + query share the same encoder.

Run:
  pip install fastapi uvicorn sentence-transformers torch
  HN_EMBED_TOKEN=<some-token> uvicorn scripts.hackernews.embed_service:app \
    --host 0.0.0.0 --port 8011

Auth: bearer token via HN_EMBED_TOKEN env var (matches Vercel env on the
client side). Public-but-rate-limited still keeps latency predictable for
production traffic.
"""
from __future__ import annotations
import os, time
from contextlib import asynccontextmanager
from typing import Optional
from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel, Field
from sentence_transformers import SentenceTransformer
import torch

MODEL_NAME = os.environ.get("HN_EMBED_MODEL", "Alibaba-NLP/gte-large-en-v1.5")
TOKEN = os.environ.get("HN_EMBED_TOKEN")
DIM = 1024

_model: Optional[SentenceTransformer] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _model
    device = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
    print(f"[embed-service] loading {MODEL_NAME} on {device}", flush=True)
    _model = SentenceTransformer(MODEL_NAME, device=device, trust_remote_code=True)
    real_dim = _model.get_sentence_embedding_dimension()
    if real_dim != DIM:
        raise RuntimeError(f"expected dim {DIM}, got {real_dim}")
    print(f"[embed-service] ready (dim={real_dim})", flush=True)
    yield


app = FastAPI(title="hackernews-embed", lifespan=lifespan)


class EmbedRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=8000)


class EmbedResponse(BaseModel):
    embedding: list[float]
    dim: int
    model: str
    latency_ms: int


def _check_auth(authorization: Optional[str]):
    if not TOKEN:
        return  # auth disabled when no token configured
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="missing bearer")
    if authorization.removeprefix("Bearer ").strip() != TOKEN:
        raise HTTPException(status_code=401, detail="bad token")


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_NAME, "dim": DIM, "loaded": _model is not None}


@app.post("/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest, authorization: Optional[str] = Header(default=None)):
    _check_auth(authorization)
    if _model is None:
        raise HTTPException(status_code=503, detail="model not loaded")
    t0 = time.time()
    emb = _model.encode([req.text], normalize_embeddings=True, convert_to_numpy=True)[0]
    return EmbedResponse(
        embedding=emb.tolist(),
        dim=DIM,
        model=MODEL_NAME,
        latency_ms=int((time.time() - t0) * 1000),
    )
