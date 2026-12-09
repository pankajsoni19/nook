import type { SearchSegment } from "./searchApi";

/**
 * A search hit's highlighted text: plain text segments drawn as React text nodes (never HTML), each
 * `hit` segment in a <mark>. The search pages and the ⌘K palette's result rows draw hits with it.
 */
export function Marked({ segments, fallback }: { segments: readonly SearchSegment[]; fallback?: string }) {
  if (!segments.length) return <>{fallback ?? ""}</>;
  return <>{segments.map((segment, index) => segment.hit ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>)}</>;
}
