// Lightweight in-process rate limit for hackernews APIs.
// Stateless across deploys — fine for a public funnel where the goal is to
// stop low-effort spam, not authoritative quota enforcement.

const buckets = new Map<string, number[]>();

export function checkRate(key: string, max: number, windowMs: number): boolean {
  return checkRateWithRetry(key, max, windowMs).ok;
}

// Returns ok + the retryAfterSec when the next slot frees up. Use this when
// you want to set a `Retry-After` HTTP header on a 429 so the client can
// render an actual countdown instead of "try again later".
export function checkRateWithRetry(
  key: string,
  max: number,
  windowMs: number,
): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  const arr = buckets.get(key) ?? [];
  const fresh = arr.filter((t) => now - t < windowMs);
  if (fresh.length >= max) {
    buckets.set(key, fresh);
    const oldest = fresh[0] ?? now;
    const ms = Math.max(1000, windowMs - (now - oldest));
    return { ok: false, retryAfterSec: Math.ceil(ms / 1000) };
  }
  fresh.push(now);
  buckets.set(key, fresh);
  return { ok: true };
}

import crypto from "node:crypto";

export function ipHash(ip: string): string {
  const pepper = process.env.HACKERNEWS_RATE_PEPPER ?? "hackernews-rate-pepper-default";
  return crypto.createHash("sha256").update(ip + ":" + pepper).digest("hex").slice(0, 32);
}

export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string") return xff.split(",")[0]!.trim();
  if (Array.isArray(xff)) return xff[0] ?? "0.0.0.0";
  const real = headers["x-real-ip"];
  if (typeof real === "string") return real;
  return "0.0.0.0";
}
