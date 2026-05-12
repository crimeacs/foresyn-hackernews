import { useEffect, useState } from "react";
import { timeAgo } from "@/lib/hackernews/client/timeAgo";

// Wraps timeAgo() so the rendered string is computed once on the client after
// mount and refreshed every minute. SSR emits an empty span; the visual is
// stable from the user's perspective because mount happens on the same paint.
// Without this wrapper the SSR string ("0 seconds ago") and the CSR string
// ("a moment later") differ enough to trip React #418/#423/#425 hydration
// errors on every item-page load.
export function TimeAgo({ iso }: { iso: string | null | undefined }) {
  const [label, setLabel] = useState<string>("");
  useEffect(() => {
    if (!iso) return;
    setLabel(timeAgo(iso));
    const id = setInterval(() => setLabel(timeAgo(iso)), 60_000);
    return () => clearInterval(id);
  }, [iso]);
  return (
    <span suppressHydrationWarning>{label}</span>
  );
}
