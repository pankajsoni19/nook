import { beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { KINDS } from "./support/searchKinds";

/**
 * T861, D1725: what a member can observe about their own search (which items, in which order, and
 * `truncated`) does not change when other people's items they cannot read hold the same word, even
 * when those hold more than a million positions of it (the threshold of the removed position gate,
 * which sent such searches to a newest-first, cut path).
 *
 * The member's items all have the same number of tokens and hold the word 1 to 6 times, so bm25
 * orders them by that count whatever the table's document frequency and average length are
 * (FTS5's ranking weights are over the whole table; see T861).
 */

const { HEAVY_TEST_TIMEOUT_MS } = await import("./support/cpuTime");

const TOKENS = 24;
const OVER_GATE = 1_100_000;

let member: Session;
let other: Session;
beforeAll(async () => {
  member = await createUser("Stats member");
  other = await createUser("Stats other");
});

for (const kind of KINDS.filter((each) => ["notes (search page, ⌘K)", "files"].includes(each.name))) {
  describe(kind.name, () => {
    test("results, their order and truncated do not change when others' unreadable items hold the word", async () => {
      const term = `u${crypto.randomUUID().replace(/-/g, "").slice(0, 5)}`;
      // Shuffled so neither insertion nor time order is the bm25 order.
      const counts = [3, 6, 1, 5, 2, 4];
      const mine = counts.map((count, at) => {
        const words = [...Array.from({ length: count }, () => term), ...Array.from({ length: TOKENS - count }, (_, filler) => `filler${filler}`)];
        return { count, id: kind.seed(member.userId, `Mine ${at}`, words.join(" ")).id };
      });
      const observe = async () => {
        const page = await kind.search(member.userId, term, 4);
        const all = await kind.search(member.userId, term, 10);
        return { page: { ids: page.ids, truncated: page.truncated }, all: { ids: all.ids, truncated: all.truncated } };
      };
      const before = await observe();
      expect(before.page.truncated).toBe(true);
      expect(before.all.truncated).toBe(false);
      expect(before.all.ids).toEqual([...mine].sort((a, b) => b.count - a.count).map((item) => item.id));
      expect(before.page.ids).toEqual(before.all.ids.slice(0, 4));

      // The other person's private items, live and binned, with over a million positions of the word.
      const perItem = Math.floor(kind.cap / (term.length + 1));
      const text = `${term} `.repeat(perItem);
      const items = Math.ceil(OVER_GATE / perItem);
      db.transaction(() => {
        for (let at = 0; at < items; at += 1) kind.seed(other.userId, `Theirs ${at}`, text, { binned: at % 4 === 3 });
      })();
      expect(items * perItem).toBeGreaterThan(1_000_000);

      expect(await observe()).toEqual(before);
    }, HEAVY_TEST_TIMEOUT_MS);
  });
}
