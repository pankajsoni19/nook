# Emoji as a writing feature (lane EMOJI)

Requested 2026-12-05. Before this, emoji existed only as the 12 comment reactions (`shared/reactions.ts`) and as an agent's icon (`src/ui/EmojiPicker.tsx` over a hand-written table of a few hundred emoji, Unicode 13 and older, no shortcodes, no skin tones).

This plan makes emoji a first-class part of writing: type `:name` to pick one, or open the picker, in the note editor and in comment boxes, on one shared emoji set.

Ids used by this lane: decisions **D1400–D1429**, tests **T707–T736**. No migration (170–171 stay unused, see D1404).

## 1. What ships

1. **`:shortcode` autocomplete.** Typing `:` and two characters opens a short list by the caret. ↑/↓ move, Enter or Tab pick, Escape closes, mouse and touch work. Picking writes the Unicode emoji.
2. **`:name:` conversion.** Typing the closing colon of a complete, known shortcode (`:tada:`) replaces it with the emoji.
3. **Picker entry points.** In the note editor: the slash item **Emoji** (`/emoji`) and an **Insert emoji** button in the note toolbar. In comment boxes: a small smiley button. All open the existing `EmojiPicker` panel (search, categories, recently used), which gains a skin tone choice.
4. **One emoji set** for the picker (including the agent icon picker), the list, and the conversion.

Emoji are stored as plain Unicode text (D1400). Nothing on the server changes.

## 2. Decisions

- **D1400 Plain Unicode, no node.** An emoji is ordinary text in Markdown, a comment body, or a title. No Tiptap node, no mark, no server parsing. Markdown round trip, search, export, PDF, MCP, and mail are untouched.
- **D1401 Data source: `emojibase-data`, generated at build time.** The hand-written table is old (Unicode 13), small, and has no shortcodes or skin tones; keeping it current by hand is the wrong job. `emojibase-data` (MIT, maintained, tracks each Unicode release) carries names, tags, groups, per-emoji version, skin variants, and shortcode presets. It is a **devDependency pinned to an exact version**. `scripts/buildEmojiCatalog.ts` reads it and writes `src/ui/emojiCatalog.json`, which is checked in. The app imports only that file, so:
  - nothing is fetched at run time and no sprite or CDN is involved (CSP-safe; native glyphs only);
  - the shipped data is as small as we choose (one row per emoji: glyph, name, shortcodes, tags, a skin tone flag);
  - updating is "bump the pin, run the script, review the diff".
  A test regenerates the catalog in memory and compares it with the checked-in file (skipped where the package is not installed, such as the Docker verify image if devDependencies are absent).
  Rejected: importing the package's JSON at run time (the full data with versions is several times larger than needed; the compact file has no versions); `gemoji`/`unicode-emoji-json` (no skin variant data or no shortcodes); an emoji picker component package (brings its own UI, styles, and often sprites; we already have an accessible picker with history handling).
- **D1402 Unicode cap.** The catalog includes emoji up to **Emoji 15.0** (constant in the script). Newer ones draw as empty boxes on many current systems, and there is no image fallback. Raise the cap in a later release. Country flags are included although Windows draws them as two letters (a platform limit).
- **D1403 Shortcodes: GitHub's names first.** Each emoji lists the `github` preset's shortcodes, then the `emojibase` preset's for emoji GitHub has none for. A shortcode maps to exactly one emoji (GitHub wins a clash). `:+1:`, `:tada:`, `:smile:` work as people expect.
- **D1404 Skin tone and recently used stay in the browser (`localStorage`), not on the server.** Keys `mynotes.emoji.skinTone` (0–5) and the existing `mynotes.emoji.recent`. The server's preferences row (`server/preferences.ts`) is a compare-and-swap on one revision shared with the module list and the sidebar layout, and every write is audited. A "recently used" list changes on every pick: storing it there would add an audit row per emoji and make emoji picks race with sidebar and module saves (409s). Skin tone alone could live there but would need a new column (a migration) for one small value. Result: no migration, no API change; the cost is that the choice is per browser. Syncing skin tone across devices is listed as a leftover for the operator to decide.
- **D1405 Skin tone rule.** The generator marks an emoji as toned only when all five of emojibase's single-tone variants equal "insert the modifier after the first code point, dropping a U+FE0F there". The client applies that rule; multi-person emoji with two tones are offered in the default tone only. Recently used stores the base glyph and is drawn in the current tone.
- **D1406 One trigger rule for both composers** (`src/ui/emojiTrigger.ts`, pure):
  - The `:` must be at the start of the text or line, or directly after whitespace, `(`, or another emoji. So `10:30`, `https://…`, `std::vector`, `key:value` never open the list.
  - The query is `[A-Za-z0-9_+-]`, 2 to 32 characters, starting with a letter, a digit, `+` or `-`. A space ends it. The list opens at two characters and only while something matches.
  - Never inside code: a code block or inline code in the rich editor; in a textarea, inside a ``` fence or after an odd number of backticks on the line. *As built (review R6, R9):* the rich editor applies the odd-backtick rule to its textblock too (an inline code span still being typed, `` x `a :ta ``), for the list and the conversion; a textarea fence closes only with a line of its own character (``` or ~~~), at least as long.
  - Never during IME composition, never in a read-only editor.
  - Escape dismisses that `:` until a new one is typed.
  - Ranking: exact shortcode, shortcode prefix, name-word prefix, then substring of shortcode, name, or tags. At most 8 rows (5 at phone width). *As built (QA Q7):* among equal ranks, the person's recently used emoji come first (newest first); otherwise the order is unchanged.
  - *As built (review R2, R4, R5, R7):* the list closes when the host changes the text (a send clears the box) or disables the field. Only one list shows: in a textarea the nearer trigger wins; in the rich editor the @mention picker stays closed while the emoji list shows, and once an emoji is in its query. In a textarea, one Escape closes both lists, and an emoji written into an open "@" query closes that query (no search for "An 🚀"). A pick, a conversion, or the insert button that would take a textarea past its `maxLength` is refused whole, with a short notice for a pick.
- **D1407 Closing-colon conversion is typing only.** It runs when the person types the final `:` of `:name:` (same position and code rules as D1406) and `name` is an exact shortcode. Pasted text is never converted. In the rich editor it is an input rule, so Backspace right after it restores the typed text. *As built:* a one-character name converts too (`:x:` → ❌, `:o:`), since only an exact shortcode converts; the list still needs two characters. In the rich editor the rule converts only when the document already holds the name up to the closing colon, so text inserted several characters at once (dictation, a text expander, a burst the browser reports as one input) is kept as typed, as in a textarea; before the second browser QA such an insert with text before the name made Tiptap's range end before it started and the write split the paragraph.
- **D1408 Shared pieces, not per-screen copies.** There are two composer implementations that people write prose in:
  1. the rich editor `NoteEditor` (Tiptap): notes and task card descriptions (card composer and card dialog);
  2. `MentionTextarea` (a `<textarea>`): task card comments (new and edit), workspace item comments (`ItemTimeline`'s comment box, used by every workspace item and by the notes Comments panel the NCOMMENTS lane is adding), goal check-in notes, CRM record notes, and long-text answers in question sets.
  The rich editor gets one extension (`src/editor/emoji.tsx`). Textareas get one hook (`useEmojiTextarea` in `src/ui/emojiTextarea.tsx`), used by `MentionTextarea`, so all its hosts inherit the autocomplete and the conversion. Both render the same list component and use the same model and trigger functions.
- **D1409 Picker buttons.** *As built (QA Q5, Q6):* a second press on a picker's own button closes it (the popover ignores a press on its trigger as "outside"), focus goes back to the composer in the same event (Tiptap's `focus` command waits a frame, so the editor is focused directly), and the note toolbar button has `aria-expanded`. The comment-box button is one component (`EmojiInsertButton`) that inserts at the textarea's caret. It is placed in the two comment composers: `ItemTimeline`'s comment box (next to Attach files) and the task card's comment composer (next to Attach). Other `MentionTextarea` hosts have the autocomplete without a button.
  The note toolbar button sits in the Notes editor header (`.toolbar-actions`, shown only when the note can be edited) and, at phone width, as a row in that header's "More actions" menu. Card descriptions have no toolbar; there the slash item is the entry point.
- **D1410 Not covered, on purpose.**
  - **Chat composer and the message editor** (`src/chat/ChatApp.tsx`): their own textarea, not a shared composer, and chat screens must stay exactly as they are (TODO "Watch").
  - **Reports "Ask for a change"** and other AI instruction boxes, SQL, form builders, settings fields, titles (note titles, `CardTitleField`): plain inputs. Emoji typed from the OS keyboard or pasted work there as before; no list.
  The hook is generic over a textarea, so any of these can adopt it later with one line.
- **D1411 The picker is the existing one, extended.** *As built (QA Q1–Q4, review R3, R8):* a section off screen gets only an estimated block size (`contain-intrinsic-block-size`; `contain-intrinsic-size` set the width too and the popover grew to about 1,400 px); a category jump measures boxes on screen (with `content-visibility` a heading's `offsetParent` is its own section) and measures again until the section stays put; the sheet's category buttons are 44 × 44 in a row that scrolls sideways; the picker's buttons are not resized by a host's `button` rules, and the card dialog's sticky comment composer is lifted over the comment avatars while its popover is open; the phone sheet's Close and scrim return focus to the composer; `/emoji` reads the caret when the popover is placed, after the slash text is gone. *Second browser QA:* the desktop popover is placed once, when it opens and often before the emoji have loaded, so its size no longer depends on them: the body is the grid's width with the scrollbar's room kept (the card composer's popover had shrunk to the room left of the viewport's edge and clipped the eighth column), and the popup is the shared 320 px cap tall; `DropdownSurface` takes an optional `minRoom` (default unchanged for every list) and the picker passes 320, so near the bottom of the window it opens above its trigger or caret rather than as a strip with one row of emoji. `EmojiPickerPanel` keeps its layout, keyboard model, and history layer (`DropdownSurface`). Changes: it reads the generated catalog (loaded on demand), has a ninth category (Flags), a skin tone control in its head, and an insert mode (no current value, focus returns to the composer, anchor may be the caret). The **agent editor's trigger button is unchanged** in markup and style; its panel shows the larger set, limited to glyphs that fit the agent icon's 16-unit limit.
- **D1412 Loading.** *As built (review R1):* both lazy chunks are soft (`softImport` in `src/chunkReload.ts`): when one cannot load (a tab on an old build after a release, or offline), the page does not reload under the person typing and the app does not crash. The update notice is still told. The list just does not show (typing waits 10 s before asking again), the picker closes with a notice, and the next open loads again (no failed promise or failed `React.lazy` is kept). The catalog is a separate chunk loaded the first time a `:` could start a shortcode, or a picker opens. Until it arrives the list simply does not show; a conversion typed before it loads is skipped. The main chunk gains only the trigger code. *As built:* the lazy chunk is `emojiRuntime.ts` (the JSON plus the ranking, skin tone, recents, and the list component); composers load the picker panel lazily too (`emojiPickerLazy.ts`), so the main chunk carries the trigger rule, the loader, the textarea hook, the editor extension's shell, and the insert button (about 11 kB raw, 4 kB gzip).
- **D1413 Phones.** *As built (review R10):* on Android keyboards that compose Latin words, the `:` list and the conversion may not appear, by design (nothing happens during IME composition); the keyboard's emoji key and the picker work. The OS keyboard already has emoji, so the list stays small (5 rows), sits by the caret, never takes focus, opens no sheet and no history entry, and never reacts during composition. The picker at ≤ 760 px is the existing bottom sheet (targets ≥ 44 px) and closes with browser Back.
- **D1414 Accessibility.** The list is a `listbox` of `option`s named "name, :shortcode:" (the glyph is `aria-hidden`), with `aria-selected` on the active row; the textarea points at it with `aria-controls` / `aria-activedescendant` as the mention picker does. *Later (D1704):* the rich editor's `:` and @ lists do the same on the editable element (`aria-autocomplete`, and while open `aria-expanded`, `aria-controls`, `aria-activedescendant`). Picker cells keep their names. The skin tone control is a labelled radio group.
- **D1415 Rendering.** Emoji are text in the surrounding font stack; no wrapper spans. Line boxes in notes, lists, and comments must not grow (they use a numeric or fixed `line-height`; QA measures a line with and without emoji). No font is bundled.
- **D1416 MCP.** No new tools. Emoji are text in fields the existing tools already read and write.

## 2a. Decision log

Section 2 states each rule. This log records, for the decisions a maintainer would ask "why?" about, who decided, what else was considered, and whether it can be undone. All dated 2026-12-05. "Feature director" is the lane's director; "worker" is an implementer, reviewer, or QA worker whose choice the director signed off. Ids D1400–D1429 belong to this lane.

### D1401 Emoji data: a maintained package, generated into a checked-in file

- **Decided by:** feature director, on the operator's standing preference for a maintained package over a home-grown table (exact pin, licence checked, CSP-safe).
- **Context:** the hand-written table (`emojiData.ts`, D91 family picker) had a few hundred emoji up to Unicode 13, no shortcodes, no skin tones. The feature needs all three.
- **Alternatives:**
  - *Keep and extend the table by hand.* No dependency; but about 1,500 missing emoji, shortcodes and skin variants to type and keep current. Rejected.
  - *Import `emojibase-data` JSON at run time.* Simplest code; but the full file (the only one with per-emoji versions) is several times larger than what we show, and a runtime dependency.
  - *An emoji picker component package (emoji-mart and similar).* Complete UI; but its own styles, sprites or remote data by default, and it would replace a picker that already has our history, sheet, and focus rules (D69, D91).
  - *`gemoji`, `unicode-emoji-json`.* Smaller; but no skin variant data or no shortcodes.
  - *Chosen: `emojibase-data` 18.0.0 (MIT) as a devDependency; `scripts/buildEmojiCatalog.ts` writes `src/ui/emojiCatalog.json`.* The package stays the source of truth, the shipped data is one compact row per emoji (143 kB raw, 41 kB gzip, its own lazy chunk), nothing is fetched at run time, and a test (T707) fails when the file and the pinned package disagree.
- **History:** follows "prefer packages over reinventing" and the exact-pin rule; departs from the earlier "no npm dependency" comment in `emojiData.ts`, which was written for a table of a few hundred icons.
- **Reversible:** yes. Emoji are stored as text, so the catalog can be regenerated from another source with no data change.

### D1402 Cap at Emoji 15.0

- **Decided by:** feature director.
- **Context:** native glyphs only (no image fallback, CSP), so an emoji the system font lacks draws as an empty box.
- **Alternatives:** *no cap* (newest emoji, but boxes on many current systems); *detect support per glyph with a canvas* (accurate, but slow for 1,900 glyphs and fingerprint-like); *cap at a version* (chosen: a constant in the generator; 15.0 is from 2022 and is drawn by current Android, iOS, macOS, and Windows).
- **Reversible:** yes: change the constant, run the script.

### D1403 Shortcode names: GitHub's first, then emojibase's

- **Decided by:** feature director; wording corrected after review (R10: the docs must not promise Slack names).
- **Alternatives:** *Slack/iamcal names* (familiar to chat users, but notes and comments here are Markdown, where GitHub's names are the convention); *all presets merged* (more aliases, but clashes where one name means two emoji). GitHub first, emojibase for the rest, one emoji per name.
- **Reversible:** yes; adding aliases later breaks nothing because the stored text is the emoji, not the name. A messaging lane that wants Slack aliases can add a preset in the generator.

### D1404 Skin tone and recently used live in the browser — confirmed by the operator

- **Decided by:** feature director, as a reversible default; **confirmed by the operator on 2026-12-05** ("Keep per browser") when asked whether skin tone should follow the person across devices. Status: final.
- **Context:** the root director suggested the preferences mechanism (`server/preferences.ts`, D92, D1295) if these are stored per user.
- **Alternatives:**
  - *Both on the server.* Same on every device; but the preferences row is one compare-and-swap revision shared with the module list and the sidebar layout, and every write is audited: each emoji pick would add an audit row and could 409 a sidebar save.
  - *Skin tone on the server, recents local.* Tone follows the person; needs a new column (migration 170) and API field for one small value.
  - *Both in `localStorage`* (chosen): no migration, no API change, and "recently used" was already there (`mynotes.emoji.recent`).
- **Reversible:** yes. Moving skin tone to the server later is additive (read the local value as the first default).

### D1406, D1407 Trigger and conversion rules

- **Decided by:** feature director (rules); workers found and fixed the edge cases below, signed off by the director.
- **Context:** a `:` list that opens in the wrong place is worse than none; people type times, URLs, code, and YAML in notes.
- **Choices and why:**
  - *Two characters before the list opens* (one would open on every `:a`); one-character names still convert on the closing colon (`:x:`) because only an exact name converts (worker).
  - *Allowed before the `:`: start, whitespace, `(`, an emoji.* Same positions as the @mention picker (D1321) plus "after an emoji" so `:tada::rocket:` works.
  - *Never in code,* in both composers, including an unfinished backtick span in the rich editor (review R6) and fences that match their own marker (R9).
  - *Typing only.* Pasted text, and text that arrives several characters at once (dictation, text expanders), is never converted (second QA: such an insert corrupted the paragraph through an inverted range; keeping it as typed matches paste and the textarea).
  - *No emoticons* (`:)`): rejected, it changes punctuation people meant.
  - *Ranking:* exact, prefix, name word, substring; among equals the person's recently used come first (QA: `:roc` listed rock above rocket). No usage statistics are collected.
  - *One popover:* with an "@" query and a `:` query both possible, the nearer trigger wins and one Escape closes it, in both composers (review R4, R5).
- **Reversible:** yes; these are client rules with tests T710–T713, T719, T720, T734, T735, T736b.

### D1408, D1410 Which composers are covered

- **Decided by:** feature director.
- **Context:** the root director asked for shared code over per-screen copies, and for chat only "if it shares a composer cleanly".
- **Result:** two implementations carry all prose writing with mentions: `NoteEditor` (notes, card descriptions) and `MentionTextarea` (card comments, item comments, goal check-ins, CRM notes, long answers). Both are covered through one extension and one hook. Chat has its own textarea and its screens are frozen (TODO "Watch"), so it is not covered. Titles and other plain inputs are not covered either: the hook can be bound to any textarea (see "Reusing emoji in a new composer"), which is how the MESSAGES lane is expected to adopt it.
- **Alternatives:** *patch every `<textarea>` in the app* (about 35 files, many of them SQL, settings, or AI instruction boxes where a list is noise); *a global document-level listener* (one place, but it would act on inputs that never asked for it, including password and code fields). Rejected.
- **Reversible:** yes; coverage grows one host at a time.

### D1409 Where the buttons are

- **Decided by:** feature director.
- **Context:** the note editor has no formatting toolbar, only a selection bubble; the Notes header is the note's toolbar.
- **Alternatives:** *a button in the selection bubble* (every `NoteEditor` host gets it, but it only shows with a selection and would replace it); *a new formatting bar* (a bigger design change than this feature); *the Notes header button plus `/emoji` everywhere* (chosen). Comment boxes get the button in the two comment composers only; other `MentionTextarea` hosts are forms where a button row does not exist.
- **Reversible:** yes.

### D1411 Keep and extend the existing picker; D1418 its size and side

- **Decided by:** feature director (extend, not replace); workers for the layout fixes after browser QA.
- **Context:** the picker (D91 family) already had search, a keyboard grid, the phone sheet, and Back handling (D69). The agent editor's trigger must not change (operator, 2026-10-22).
- **Notes a maintainer will need:**
  - Sections off screen use `content-visibility` with an estimated **block** size only. `contain-intrinsic-size` with one length also sets the width and made the popover 1,400 px wide (first QA).
  - The popover has a fixed width (the grid's) and height (320 px, equal to the shared maximum), so it is placed correctly before the catalog arrives.
  - **D1418:** `placePopover` / `DropdownSurface` take an optional `minRoom`; the picker passes 320 so it opens on the side where it fits. The default is unchanged for every other dropdown. A CSS-only fix was not possible because the side is chosen in placement code.
  - The popover renders in the owner's subtree, not a portal (as `ReactionPicker` does), so a dialog's focus trap covers it; in exchange the picker guards its buttons against host `button` rules and the card composer is lifted while its popover is open.
  - Phone sheet category buttons are 44 × 44 in a row that scrolls sideways (nine do not fit 390 px at that size; shrinking them broke the 44 px rule).
- **Reversible:** yes.

### D1417 Soft chunks: an optional feature's chunk never reloads the page

- **Decided by:** worker proposal after review (R1), feature director sign-off.
- **Context:** since v0.49.0 a failed lazy chunk reloads the page once (C14, `src/chunkReload.ts`). The emoji catalog loads on a keystroke, so a tab left open across a release would reload under someone typing a comment.
- **Alternatives:** *leave it* (consistent, but can lose a draft for an optional list); *catch the error only in the emoji loader* (does not stop the reload: Vite fires `vite:preloadError` first); *`softImport(hint, load)` in `chunkReload.ts`* (chosen: a generic wrapper; the update notice is still told, the import rejects, the caller shows a notice and retries next time).
- **History:** extends C14 and the update notice; other optional lazy features may use it.
- **Reversible:** yes.

### D1423 Reuse API for other composers

- **Decided by:** feature director, after the reviewer showed the first hook needed six wiring points.
- **Result:** `useEmojiTextarea(...).bind(handlers)` plus `.list` for a textarea; `useEditorEmojiPicker()` for a Tiptap host; `EmojiInsertButton` beside a textarea; caret helpers in `src/ui/caretPopover.ts`. Documented below with examples. The NCOMMENTS and MESSAGES lanes should use these and not copy code.
- **Reversible:** yes (internal API).

### D1424 Mail splits joined emoji — pending operator

- **Decided by:** feature director: leave as is in this lane. **Pending operator / root director:** whether to relax the mail filter.
- **Context:** `UNSAFE_CHARS` in `server/mail/html.ts` removes zero-width characters, U+200D included, as an anti-spoofing rule (T222). A joined emoji (👨‍👩‍👧, 🧑‍💻) therefore arrives in mail as its parts. Other emoji are unchanged (T731 pins this).
- **Alternatives:** *keep a ZWJ only between two pictographs* (correct emoji in mail; a small change to a security filter, which is outside this lane and deserves its own review); *leave it* (chosen for now: cosmetic, in mail only).
- **Reversible:** yes either way.

## 3. Files

New (owned by this lane):

| File | Purpose |
| --- | --- |
| `scripts/buildEmojiCatalog.ts` | Generator: emojibase-data → `src/ui/emojiCatalog.json`. Exports the pure build function for the freshness test. |
| `src/ui/emojiCatalog.json` | Generated catalog (checked in). |
| `src/ui/emojiTrigger.ts` | Pure trigger rules: find `:query` at a caret, code detection, insert-at-caret. (*As built:* detecting a completed `:name:` moved to `emojiConvert.ts`, in the emoji chunk.) |
| `src/ui/EmojiSuggestList.tsx` | The list (listbox), shared by both composers. |
| `src/ui/emojiTextarea.tsx` | `useEmojiTextarea`: autocomplete and conversion for a `<textarea>`. |
| `src/ui/EmojiInsertButton.tsx` | The comment-box picker button. |
| `src/editor/emoji.tsx` | Tiptap extension: suggestion, input rule, `openEmojiPicker` command. |
| `src/ui/emojiRuntime.ts` | The lazy chunk: imports the JSON; rows for the list, `:name:` lookup, recents (D1412). |
| `src/ui/emojiPickerLazy.tsx` | The picker panel loaded on first open, for composers, with a local error boundary (R1). |
| `src/ui/caretPopover.ts` | The caret's box in a textarea and where a list goes by it (shared by the @mention and emoji lists). |
| `src/ui/EmojiTextareaList.tsx` | The textarea's list: placement by the caret, portal (emoji chunk). |
| `src/ui/emojiConvert.ts` | A completed `:name:`, and an insert within a field's `maxLength` (emoji chunk). |
| `src/editor/emojiEditorRules.ts` | The rich editor's match, input rule, and when the @mention picker stays closed (emoji chunk). |
| `src/editor/emojiSuggestRender.tsx` | The rich editor's list renderer (emoji chunk). |
| `src/editor/useEditorEmojiPicker.tsx` | The editor-side picker: extension, open at the caret or a button, toggle, insert at the selection, focus back. |
| `src/ui/emojiSuggest.css` | The list and the comment-box button. |

Changed:

| File | Change |
| --- | --- |
| `src/ui/emojiData.ts` | Replaced: types, lazy loader and hooks (the only part in the main chunk). The hand-written table is removed. |
| `src/ui/emojiModel.ts` | Category metadata, building the catalog from the file, search, shortcode ranking, skin tone, recents. The Symbols jump icon is now 🔣 (Unicode files ❤️ under Smileys). |
| `src/ui/Listbox.tsx` | The popup's anchor type loosened to "anything with a bounding box" (the caret); the sheet's Close and scrim call `onClose()` without the click event (R3). |
| `src/ui/EmojiPicker.tsx`, `emojiPicker.css` | D1411. |
| `src/ui/mentions/MentionTextarea.tsx` | Uses `useEmojiTextarea`; the emoji list takes the keys while it is open. |
| `src/ui/activity/ItemTimeline.tsx`, `src/tasks/CardDialog.tsx` | The emoji button in the comment composer. |
| `src/editor/NoteEditor.tsx` | Uses `useEditorEmojiPicker` for `/emoji` and the toolbar control. |
| `src/editor/mention.tsx` | The @mention picker stays closed while the emoji list shows or once an emoji is in its query (R4). |
| `src/chunkReload.ts` | `softImport`: a chunk whose failure does not reload the page (R1). |
| `src/editor/slash.ts` | One item: Emoji. |
| `src/notes/NotesApp.tsx` | Toolbar button and the phone menu row. |
| `package.json`, `bun.lock` | `emojibase-data` devDependency, exact pin. |

`src/editor/extensions.ts` is **not** changed (the extension is UI-only, not part of the note schema). The NCOMMENTS lane also edits `slash.ts` and may edit `ItemTimeline.tsx`; this lane's edits there are single additive lines or blocks.

## 4. Tests

| Id | What |
| --- | --- |
| T707 | Generator: the checked-in catalog equals a fresh build from the pinned package (skipped without the package). |
| T708 | Catalog shape: every glyph unique; every shortcode unique and `[a-z0-9_+-]+`; no emoji newer than the cap; nine categories, none empty; `:smile:`, `:+1:`, `:tada:`, `:rocket:` resolve. |
| T709 | Skin tone: applying each tone to toned emoji (including a ZWJ sequence and one with U+FE0F) gives the expected sequence; untoned emoji are unchanged; stripping a tone finds the base. |
| T710 | Trigger opens: start of text, after space, newline, `(`, another emoji; two-character minimum. |
| T711 | Trigger stays closed: `10:30`, `https://x`, `a::b`, `key:value`, `: smile`, after a space in the query, query over 32 characters. |
| T712 | Trigger stays closed in textarea code: inside a ``` fence, after an odd backtick. |
| T713 | Completed shortcode: `:tada:` found at the caret, unknown names and bad positions are not. |
| T714 | Ranking: exact, prefix, name word, substring order; the limit. |
| T715 | Insert at caret: replaces the range, caret after the emoji, surrounding text kept. |
| T716 | Recents: base glyph stored, old stored values still read, junk ignored, cap kept. |
| T717 | Skin tone preference: read, write, junk, storage unavailable. |
| T718 | Rich editor: typing `:ta` shows the list; Enter inserts the emoji; the Markdown is the plain character. |
| T719 | Rich editor: no list in a code block or inline code; `10:30` does not open it. |
| T720 | Rich editor: typing `:tada:` converts; in a code block it does not. |
| T721 | Rich editor: the Emoji slash item is offered only when the editor has `openEmojiPicker`. |
| T722 | Textarea: list opens, arrows and Enter pick, the value and caret are right, Escape closes only the list and the key does not reach the host. |
| T723 | Textarea: `:tada:` converts on the typed colon; a paste with `:tada:` does not. |
| T724 | Textarea: the mention picker still works; with both possible the nearer trigger wins. |
| T725 | List accessibility: listbox and option roles, names, `aria-selected`, `aria-activedescendant`. |
| T726 | Picker: search finds by name, tag, and shortcode; Flags category; skin tone changes the cells and persists. |
| T727 | Picker insert mode: no Remove footer, pick calls back once and closes. |
| T728 | Agent icon picker: every offered glyph fits 16 UTF-16 units; trigger markup unchanged. |
| T729 | Insert button: inserts at the textarea's caret and restores focus and caret. |
| T730 | Server pass-through: a comment and a note with emoji (a ZWJ sequence and a toned one) are stored and returned unchanged, and note search still finds the words around them. |
| T731 | Mail: a notification whose text carries emoji renders them unchanged (existing goldens unchanged). *As built:* mail removes zero-width characters (U+200D included, T222), so a ZWJ sequence arrives as its parts; the test pins that (see §6). |

Test files: `tests/emojiCatalog.test.ts` (T707–T709, T714, T716, T717), `tests/emojiTrigger.test.ts` (T710–T713, T715), `tests/emojiEditor.test.tsx` (T718–T721, a Tiptap editor with this lane's extensions rendered through `@tiptap/react`, not the whole `NoteEditor`), `tests/emojiClient.test.tsx` (T722–T727, T729), `tests/emojiPicker.test.tsx` (T726 search, T727 markup, T728), `tests/emojiServer.test.ts` (T730, T731).

| T732 | Picker: a section's placeholder sets only its block size; the jump arithmetic and a rendered jump that settles; Back closes only the picker (popover and sheet); the sheet's Close and scrim return focus; a press on the trigger toggles; the sheet's 44 px jumps and the host-rule guards (CSS). |
| T733 | Chunk failure: a soft import's failure tells the update notice but never reloads; other chunks still reload; the runtime loader keeps no failure and typing waits; no list while it cannot load; the picker closes with a notice, focus back, and loads on the next open. |
| T734 | Textarea: the list closes when the host clears the text or disables the field; one Escape over an "@" query; no mention search after a conversion; `maxLength` (pick, conversion, button); focus back at once; the list above the caret held by its bottom; `aria-expanded`; recents first among equals; fences. |
| T735 | Rich editor: one popover with `@ana :ta`; the open backtick rule; `/emoji` placed after the slash text is gone (through `useEditorEmojiPicker`); the real `NoteEditor` with a toolbar control (toggle, focus, pick at the selection, `/emoji`). |
| T736 | Reuse: a plain textarea with `emoji.bind`; the caret helpers in one module. |
| T736b | Second browser QA: placement with `minRoom` (a list stays below with 160 px, the picker flips); the rendered picker opens above a trigger near the bottom; the popover's width and height rules; text inserted several characters at once is kept as typed (no conversion at an inverted range); a closing colon typed over a selection converts; the list's layer is out of the flow before it is first measured. |

Test files for T732–T736: `tests/emojiFixes.test.tsx` (T732–T734, T736, T736b placement and styles) and `tests/emojiEditor.test.tsx` (T735, T736b editor). T720 presses a real Backspace; T725 uses a query with several rows.

## Reusing emoji in a new composer

Three pieces, each a few lines in a new host (a messaging composer, say). Emoji stay plain text, so nothing else changes.

**(a) A plain `<textarea>`**: the `:` list, the `:name:` conversion, keys, `aria-*`, and the list's portal.

```tsx
import { useRef, useState } from "react";
import { useEmojiTextarea } from "../ui/emojiTextarea";

function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const emoji = useEmojiTextarea({ ref, value, onValueChange: setValue });
  // bind() wraps your own handlers: onKeyDown runs only when the list did not take the key.
  return <>
    <textarea aria-label="Message" maxLength={4000} {...emoji.bind({ onKeyDown: (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSend(value); setValue(""); } } })} />
    {emoji.list}
  </>;
}
```

**(b) A Tiptap editor**: the extension, `/emoji` (add `SlashCommands` too), and a toolbar button.

```tsx
import { EditorContent, useEditor } from "@tiptap/react";
import { useEditorEmojiPicker } from "../editor/useEditorEmojiPicker";

function RichComposer() {
  const emoji = useEditorEmojiPicker();
  const editor = useEditor({ extensions: [...myExtensions, emoji.extension] });
  if (!editor) return null;
  return <div>
    <button type="button" aria-label="Insert emoji" aria-haspopup="dialog" aria-expanded={emoji.open}
      onMouseDown={(event) => event.preventDefault()} onClick={(event) => emoji.toggle(editor, event.currentTarget)}>☺</button>
    <EditorContent editor={editor} />
    {emoji.element}
  </div>;
}
```

**(c) The insert button** next to a textarea (its caret, its focus back, its `maxLength`):

```tsx
import { EmojiInsertButton } from "../ui/EmojiInsertButton";

<EmojiInsertButton textareaRef={ref} value={value} onValueChange={setValue} disabled={sending} />
```

`MentionTextarea` already has (a) built in; give it a `ref` and put (c) beside it, as `ItemTimeline` and `CardDialog` do. The caret helpers (`caretRect`, `popoverPlace`) are in `src/ui/caretPopover.ts`; the emoji list's placement (`caretPopoverPlace`, held by its bottom edge above the caret) is in `src/ui/EmojiTextareaList.tsx`, in the emoji chunk. The picker and the catalog load on first use, as soft chunks (D1412).

## 5. QA

On `http://emoji.localhost:22320`, at 1585, 1280, and 390 px: the list in a note; the picker from `/emoji` and from the toolbar; a comment box with the button and the list; the agent editor's trigger compared with before; line height with and without emoji; Back closing the picker sheet at 390.

## 6. Leftovers to consider after this lane

- Skin tone synced across devices (needs a preferences column: a migration).
- The autocomplete in titles, the chat composer, and other plain textareas (D1410).
- Emoticon conversion (`:)` → 🙂): not planned; it surprises people who type code and punctuation.
- Raising the Unicode cap (D1402).
- Mail splits ZWJ emoji (👨‍👩‍👧 arrives as 👨 👩 👧): `UNSAFE_CHARS` in `server/mail/html.ts` removes U+200D with the other zero-width marks. Keeping a ZWJ between two pictographs would fix it (a server change, outside this lane).
