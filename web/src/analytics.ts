/**
 * Count a search (see functions/api/search.ts): the word and what kind of result it found.
 * A search with no match is counted without its text. Fire and forget: it never delays the
 * page, and a failure (ad blocker, offline, local dev) is ignored.
 */
export type SearchKind = "root" | "choose" | "unrooted" | "miss";

export function logSearch(kind: SearchKind, word?: string) {
  if (!import.meta.env.PROD) return; // the dev server has no Functions
  try {
    const body = JSON.stringify(kind === "miss" ? { kind } : { kind, word });
    const blob = new Blob([body], { type: "application/json" });
    if (!navigator.sendBeacon?.("/api/search", blob)) {
      void fetch("/api/search", { method: "POST", body, keepalive: true,
        headers: { "Content-Type": "application/json" } }).catch(() => {});
    }
  } catch { /* counting is best effort */ }
}
