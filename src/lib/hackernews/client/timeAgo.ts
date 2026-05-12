/** HN-style relative time: "3 hours ago", "2 days ago". Server-clock based. */
export function timeAgo(isoTimestamp: string, now: Date = new Date()): string {
  const t = new Date(isoTimestamp).getTime();
  if (Number.isNaN(t)) return "";
  const diffMs = Math.max(0, now.getTime() - t);
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return `${sec} second${sec === 1 ? "" : "s"} ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const hour = Math.floor(min / 60);
  if (hour < 48) return `${hour} hour${hour === 1 ? "" : "s"} ago`;
  const day = Math.floor(hour / 24);
  if (day < 60) return `${day} day${day === 1 ? "" : "s"} ago`;
  const month = Math.floor(day / 30);
  if (month < 24) return `${month} month${month === 1 ? "" : "s"} ago`;
  const year = Math.floor(day / 365);
  return `${year} year${year === 1 ? "" : "s"} ago`;
}
