import { db } from "../db";
import { checksum, storage } from "../storage";
import type { NoteAnchor } from "../../shared/noteAnchors";

/**
 * Which part of a comment anchor a reader who does not see the note's draft may be sent (review M2,
 * docs/plan/NOTE_COMMENTS.md D1434 amendment, T745): an anchor stores text the owner or an editor
 * selected, and that text may exist only in the draft. Such a reader gets the quote only when it is in
 * the note's PUBLISHED text, and its prefix and suffix only when prefix + quote + suffix is too.
 *
 * The comparison is fail-closed on a normalized form: lowercase letters and digits only (Unicode), of
 * the published Markdown with link and image destinations dropped. Markdown syntax is punctuation, so it
 * drops out; whatever the normalization loses can only make a match fail, which hides a quote the reader
 * could have seen (a false negative), never shows one they could not. A quote with no letter or digit
 * is hidden. A note never published has no published text: every anchor is hidden.
 */

/** The fail-closed comparison form. */
export const gateForm = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Markdown's link and image destinations (`](url "title")`) are not text a reader sees. */
const withoutDestinations = (markdown: string) => markdown.replace(/\]\([^)]*\)/g, "]");

export type PublishedGate = { form: string } | null;

const CACHE_MAX = 32;
/** `<noteId>:<version>` → the gate form of that published version. A published version never changes. */
const cache = new Map<string, string>();

/** The gate for a note's published text, read at most once per version and kept in a small LRU; null (hide all) when unpublished or unreadable. */
export async function publishedGate(noteId: string, version: number): Promise<PublishedGate> {
  if (version < 1) return null;
  const key = `${noteId}:${version}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return { form: hit };
  }
  try {
    const metadata = db.query("SELECT checksum FROM note_versions WHERE note_id = ? AND version_number = ?").get(noteId, version) as { checksum: string } | null;
    if (!metadata) return null;
    const markdown = await storage.readVersion(noteId, version);
    if (checksum(markdown) !== metadata.checksum) return null;
    const form = gateForm(withoutDestinations(markdown));
    cache.set(key, form);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return { form };
  } catch {
    return null;
  }
}

/** What of `anchor` a non-draft reader is sent: all of it, the quote alone, or nothing (`hidden`). */
export function gateAnchor(anchor: NoteAnchor, gate: PublishedGate): { anchor: NoteAnchor | null; hidden: boolean } {
  const quote = gateForm(anchor.quote);
  if (!gate || !quote || !gate.form.includes(quote)) return { anchor: null, hidden: true };
  const whole = gateForm(anchor.prefix + anchor.quote + anchor.suffix);
  return gate.form.includes(whole) ? { anchor, hidden: false } : { anchor: { quote: anchor.quote, prefix: "", suffix: "" }, hidden: false };
}

export function clearPublishedGateCacheForTests() {
  cache.clear();
}
