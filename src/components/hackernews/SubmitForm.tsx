import { useCallback, useState } from "react";
import styles from "@/styles/hackernews.module.css";
import { track, HN_EVENTS } from "@/lib/hackernews/client/analytics";

type Props = {
  initialTitle?: string;
  initialUrl?: string;
  initialBody?: string;
};

const FRIENDLY_ERRORS: Record<string, string> = {
  title_required: "Add a title.",
  title_too_long: "Title is over 200 chars — trim it.",
  url_invalid: "URL doesn’t look right. Use https://example.com or leave it blank.",
  url_too_long: "URL is too long.",
  rate_limited: "Slow down — too many submissions. Try again in a minute.",
  submit_failed: "Server didn’t accept that. Try again or simplify the title.",
};

function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  return `https://${v}`;
}

function describeError(code?: string, message?: string): string {
  if (code && FRIENDLY_ERRORS[code]) return FRIENDLY_ERRORS[code];
  if (message && !/^[a-z_]+$/.test(message)) return message;
  return "Something went wrong. Try again.";
}

export function SubmitForm({ initialTitle = "", initialUrl = "", initialBody = "" }: Props) {
  const [title, setTitle] = useState(initialTitle);
  const [url, setUrl] = useState(initialUrl);
  const [body, setBody] = useState(initialBody);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = useCallback(
    async (ev: React.FormEvent<HTMLFormElement>) => {
      ev.preventDefault();
      setError(null);
      const trimmedTitle = title.trim();
      if (!trimmedTitle) {
        setError(FRIENDLY_ERRORS.title_required);
        return;
      }
      const fixedUrl = normalizeUrl(url);
      // Reflect the auto-prepend back into the field so the user sees what we'll send.
      if (fixedUrl !== url) setUrl(fixedUrl);
      setSubmitting(true);
      track(HN_EVENTS.SUBMIT_STARTED, {
        title_len: trimmedTitle.length,
        has_url: !!fixedUrl,
        has_body: !!body,
      });
      try {
        const res = await fetch("/api/hackernews/submissions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: trimmedTitle,
            url: fixedUrl || undefined,
            body: body || undefined,
          }),
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
          setError(describeError(err.error, err.message));
          setSubmitting(false);
          track(HN_EVENTS.SUBMIT_FAILED, { error: err.error, status: res.status });
          return;
        }
        const data = (await res.json()) as { id: string };
        track(HN_EVENTS.SUBMIT_SUCCESS, { id: data.id });
        // Hard nav (window.location) rather than router.push — bypasses
        // Next.js client-router lookups against the apex page manifest
        // (which doesn't include /item/<id> under the subdomain rewrite)
        // and any service-worker / cache layer that could intercept a
        // soft transition. Path-style /item/<id> matches the canonical
        // dynamic route at /pages/hackernews/item/[id].tsx directly.
        if (typeof window !== "undefined") {
          window.location.assign(`/item/${encodeURIComponent(data.id)}`);
        }
      } catch (e) {
        setError((e as Error).message || "Network error.");
        setSubmitting(false);
      }
    },
    [title, url, body],
  );

  return (
    <form className={styles.submitForm} onSubmit={onSubmit}>
      {error ? <div className={styles.errorBox}>{error}</div> : null}
      <table>
        <tbody>
          <tr>
            <td>title</td>
            <td>
              <input
                type="text"
                name="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={200}
                placeholder='e.g. "Show HN: a tiny tool for X" — write it like the real thing'
                autoFocus
              />
            </td>
          </tr>
          <tr>
            <td>url</td>
            <td>
              <input
                type="text"
                name="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="example.com — we'll add https:// for you"
              />
            </td>
          </tr>
          <tr>
            <td>text</td>
            <td>
              <textarea
                name="body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={5}
                placeholder="Optional — first ~200 chars are folded into the embedding alongside the title. Use this for Ask HN-style posts, or to sharpen the topical fit when the title is short."
              />
            </td>
          </tr>
          <tr>
            <td />
            <td>
              <span className={styles.submitHelp}>
                After submit you’ll land on a permalink with the predicted score, the closest
                neighbors that justify it, and an inline editor to retry. Predictions are model
                output, not real votes.
              </span>
            </td>
          </tr>
          <tr>
            <td />
            <td>
              <input
                type="submit"
                value={submitting ? "scoring against 39K posts…" : "submit & predict"}
                disabled={submitting}
                style={submitting ? { opacity: 0.6, cursor: "wait" } : undefined}
              />
            </td>
          </tr>
        </tbody>
      </table>
    </form>
  );
}
