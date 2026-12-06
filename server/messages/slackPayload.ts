import { BLOCK_LIMITS, STATUS_TONES, isHttpsUrl, messageBlockSchema, parseMessageBlocks, type MessageBlock, type StatusTone } from "../../shared/messageBlocks";
import { MESSAGE_LIMITS } from "../../shared/messages";

/**
 * Slack incoming-webhook payloads to Nook messages (docs/plan/MESSAGES.md §9.3, D1574, T791). Pure:
 * no database, no network, no clock. Everything an outside tool sends is data: strings are checked
 * for type, cut to the `nook.blocks/v1` caps (counted in `truncated`), and anything that cannot be
 * shown is dropped and counted (`droppedParts`); nothing here throws on hostile input, and every
 * pattern is linear in the input (bounded character classes that cannot re-scan what an earlier
 * attempt crossed).
 *
 * | Slack                                    | Nook                                                          |
 * |------------------------------------------|---------------------------------------------------------------|
 * | `text` mrkdwn `*b*` `_i_` `~s~`          | `**b**` `_i_` `~~s~~`; `` ` `` and ``` fences kept             |
 * | `<url|label>`, `<url>`                   | `[label](url)` for http(s) and mailto; anything else as text  |
 * | `<!channel>` `<!here>` `<!everyone>`     | an @channel mention when the webhook may use it, else text   |
 * | `<@U…|name>`, `<#C…|name>`, `<!subteam…>`| the label as text (`@name`, `#name`); never a Nook mention     |
 * | `&amp;` `&lt;` `&gt;`                    | `&` `<` `>` (as text)                                         |
 * | `header`                                 | `header`                                                      |
 * | `section` text, fields, accessory        | `section` (fields as plain label/value); a url button → link |
 * | `divider`, `context` (text)              | `divider`, `context` (images dropped)                         |
 * | `actions`                                | link buttons for buttons with a url; the rest dropped         |
 * | `rich_text`                              | a `section` of Markdown (lists, quotes, preformatted)         |
 * | `image`, anything else                   | dropped (counted)                                             |
 * | `> quote` / `&gt; quote` lines           | Markdown quotes                                               |
 * | legacy `attachments[]`                   | pretext → section; colour good/warning/danger with a title    |
 * |                                          | (≤ 80 chars, not linked) → a `status` pill labelled with the  |
 * |                                          | title (shown once); otherwise a pill "Good"/"Warning"/"Danger"|
 * |                                          | and the title → `header` (a linked title → a bold link        |
 * |                                          | section); text → section, fields, footer → `context`; images  |
 * |                                          | dropped                                                       |
 *
 * The Markdown output (the message text and each section's text) is then neutralised once: nothing in
 * it can read as Nook's mention syntax (`@[…](user:…)` / `@[…](channel:…)`), except the one @channel
 * token the mapper puts in itself when the webhook may use it (review MSG-D L8). Plain-text fields are
 * drawn as text and keep their characters (review MSG-D B12).
 *
 * When `blocks` yield anything, `text` is only the fallback (Slack shows the blocks, not the text);
 * otherwise `text` is the message, with `attachments` under it. `username` and `icon_emoji` are
 * returned for the caller to vet; `icon_url`, `channel` and `thread_ts` are ignored.
 */

export type SlackMapOptions = { allowChannelMention: boolean; channelId: string };
export type SlackMapResult = {
  markdown: string;
  blocks: MessageBlock[];
  /** Parts that could not be shown (images, interactive elements, unknown blocks, blocks over the caps). */
  droppedParts: number;
  /** Strings cut to fit. */
  truncated: number;
  /** The message notifies the channel (`<!channel>` and its kin, when the webhook may use it). */
  channelMention: boolean;
  username: string | null;
  iconEmoji: string | null;
};

/** The deepest JSON nesting accepted (checked on the raw text before parsing). */
export const MAX_JSON_DEPTH = 32;

/** Whether a JSON text nests deeper than `max` (one linear pass, strings skipped). */
export function jsonTooDeep(text: string, max = MAX_JSON_DEPTH) {
  let depth = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (inString) {
      if (char === 92) index += 1;
      else if (char === 34) inString = false;
      continue;
    }
    if (char === 34) inString = true;
    else if (char === 123 || char === 91) {
      depth += 1;
      if (depth > max) return true;
    } else if (char === 125 || char === 93) depth -= 1;
  }
  return false;
}

/** `sentinel`: stands for the allowed @channel token until the whole output is neutralised. */
type Context = SlackMapOptions & { dropped: number; truncated: number; mentioned: boolean; sentinel: string };

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string | null => typeof value === "string" ? value : null;

function cut(context: Context, value: string, max: number) {
  if (value.length <= max) return value;
  context.truncated += 1;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

const unescapeEntities = (value: string) => value.replace(/&(amp|lt|gt);/g, (_all, name: string) => name === "amp" ? "&" : name === "lt" ? "<" : ">");

/** Plain text as Markdown that reads as written (the marks Markdown would act on are escaped). */
export const escapeMarkdown = (value: string) => value.replace(/[\\`*_~[\]<>#|]/g, (char) => `\\${char}`);

/** A Nook mention token must never come from outside (D1574): `@[` is written as `@\[`. */
const neutralizeMentions = (value: string) => value.replace(/@\[/g, "@\\[");

/** Characters nobody sees (zero-width, bidi controls, joiners), which may sit between `@` and `[`. */
const UNSEEN = "\\u00ad\\u034f\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff";
const AT_BRACKET = new RegExp(`(@|\\uff20|\\ufe6b|&#0*64;|&#x0*40;|&commat;)([${UNSEEN}]*)\\[`, "gi");
const MENTION_TARGET = new RegExp(`\\]([${UNSEEN}]*)\\((\\s*<?\\s*(?:user|channel)\\s*:)`, "gi");

/**
 * The whole mapped output, once (review MSG-D L8): nothing in it may read as Nook's mention syntax
 * (`@[name](user:…)`, `@[name](channel:…)`) however it was put together from segments, entities
 * (`&#64;`) or invisible characters: every `@`-like sign before `[` gets its `[` escaped, and every
 * `](user:` / `](channel:` link target its `(`. The one `@channel` token the mapper emits itself is
 * put in afterwards, from a per-call sentinel no input can know.
 */
export const neutralizeMentionSyntax = (value: string) => value.replace(AT_BRACKET, "$1$2\\[").replace(MENTION_TARGET, "]$1\\($2");

/**
 * Only the fields a card renders as Markdown (a section's `text`) are neutralised: plain-text fields
 * (header, context, field labels and values, status, button text) are drawn as React text, where
 * mention syntax is inert, so they keep their characters (`ssh root@[2001:db8::1]`, review MSG-D B12).
 */
function neutralizeBlocks(blocks: readonly MessageBlock[]): MessageBlock[] {
  return blocks.map((block) => block.type === "section" && block.text ? { ...block, text: neutralizeMentionSyntax(block.text) } : block);
}

const SAFE_LINK = /^(https?:\/\/|mailto:)/i;
const linkTarget = (value: string) => value.replace(/[()\s<>]/g, (char) => encodeURIComponent(char));

/** One `<…>` token of mrkdwn as Markdown. */
function angleToken(inner: string, context: Context, forBlocks: boolean): string {
  const bar = inner.indexOf("|");
  const target = bar >= 0 ? inner.slice(0, bar) : inner;
  const label = bar >= 0 ? unescapeEntities(inner.slice(bar + 1)) : "";
  if (target.startsWith("!")) {
    const command = target.slice(1).split("^")[0]!.toLowerCase();
    if (command === "channel" || command === "here" || command === "everyone") {
      if (context.allowChannelMention) {
        context.mentioned = true;
        return forBlocks ? "@channel" : context.sentinel;
      }
      return escapeMarkdown(`@${command}`);
    }
    // <!subteam^ID|@team>, <!date^…|fallback>: the label, as text.
    return escapeMarkdown(label);
  }
  if (target.startsWith("@") || target.startsWith("#")) return escapeMarkdown(label ? (label.startsWith(target[0]!) ? label : `${target[0]}${label}`) : target);
  const href = unescapeEntities(target);
  if (SAFE_LINK.test(href)) {
    const text = (label || href).replace(/[[\]]/g, (char) => `\\${char}`);
    return `[${text}](${linkTarget(href)})`;
  }
  // javascript:, data:, a relative path…: shown as inert text, never a link.
  return escapeMarkdown(label || href);
}

/** `*b*` → `**b**`, `~s~` → `~~s~~` on text outside code (each class stops at its mark: linear). */
const marks = (value: string) => value
  .replace(/(^|[^\w*])\*([^*\s\n][^*\n]*)\*(?![\w*])/g, (_all, before: string, inner: string) => `${before}**${inner}**`)
  .replace(/(^|[^\w~])~([^~\s\n][^~\n]*)~(?![\w~])/g, (_all, before: string, inner: string) => `${before}~~${inner}~~`);

/** Words between tokens: marks converted; `<` and `>` (stray or escaped as entities) kept as escaped text, never HTML. */
const words = (value: string) => neutralizeMentions(marks(value).replace(/[<>]/g, (char) => `\\${char}`)
  .replace(/&(amp|lt|gt);/g, (_all, name: string) => name === "amp" ? "&" : name === "lt" ? "\\<" : "\\>"));

/** Text outside code: angle tokens, marks, entities. */
function plainPart(value: string, context: Context, forBlocks: boolean) {
  let out = "";
  let last = 0;
  const pattern = /<([^<>\n]{1,2100})>/g;
  for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
    out += words(value.slice(last, match.index));
    out += angleToken(match[1]!, context, forBlocks);
    last = match.index + match[0].length;
  }
  return out + words(value.slice(last));
}

/** Slack mrkdwn as Nook Markdown (see the table above). `forBlocks`: inside a card, where @channel stays text. */
export function mrkdwnToMarkdown(input: string, context: Context, forBlocks = false): string {
  let out = "";
  let position = 0;
  // A per-call marker no input can know (the sentinel's random part behind another first character).
  const quote = `\u0000q${context.sentinel.slice(1)}`;
  while (position < input.length) {
    const fence = input.indexOf("```", position);
    const end = fence < 0 ? -1 : input.indexOf("```", fence + 3);
    const textEnd = fence < 0 || end < 0 ? input.length : fence;
    // `> quote` lines (Slack sends `&gt;`) stay quotes: marked here, put back as `> ` below (the other `>` are escaped).
    const lineStart = position === 0 || input[position - 1] === "\n";
    const text = input.slice(position, textEnd).replace(/(^|\n)(?:&gt;|>) ?/g, (all, before: string, offset: number) => !before && offset === 0 && !lineStart ? all : `${before}${quote}`);
    // Inline code spans inside the text part.
    let last = 0;
    const span = /`[^`\n]+`/g;
    for (let match = span.exec(text); match; match = span.exec(text)) {
      out += plainPart(text.slice(last, match.index), context, forBlocks) + unescapeEntities(match[0]);
      last = match.index + match[0].length;
    }
    out += plainPart(text.slice(last), context, forBlocks);
    if (textEnd === input.length) break;
    const body = unescapeEntities(input.slice(fence + 3, end));
    out += `\`\`\`${body.startsWith("\n") ? "" : "\n"}${body}${body.endsWith("\n") ? "" : "\n"}\`\`\``;
    position = end + 3;
  }
  return out.split(quote).join("> ");
}

/** A Slack text object (`mrkdwn` or `plain_text`) as Markdown, or null when it is not one. */
function textObject(value: unknown, context: Context, max: number): string | null {
  if (typeof value === "string") return cut(context, mrkdwnToMarkdown(value, context, true), max);
  if (!isObject(value)) return null;
  const text = str(value.text);
  if (text === null) return null;
  return cut(context, value.type === "plain_text" ? escapeMarkdown(unescapeEntities(text)) : mrkdwnToMarkdown(text, context, true), max);
}

/** `*b*`, `_i_`, `~s~` as their words (plain-text places: headers, labels, context lines). Linear as `marks`. */
const stripMarks = (value: string) => value
  .replace(/(^|[^\w*])\*([^*\s\n][^*\n]*)\*(?![\w*])/g, "$1$2")
  .replace(/(^|[^\w~])~([^~\s\n][^~\n]*)~(?![\w~])/g, "$1$2")
  .replace(/(^|[^\w_])_([^_\s\n][^_\n]*)_(?![\w_])/g, "$1$2");

/** A text object as plain text (headers, labels, context lines): marks and links reduced to words. */
function plainText(value: unknown, context: Context, max: number): string | null {
  const raw = isObject(value) ? str(value.text) : str(value);
  if (raw === null) return null;
  const marked = isObject(value) && value.type === "plain_text" ? raw : stripMarks(raw);
  const text = unescapeEntities(marked.replace(/<([^<>\n]{1,2100})>/g, (_all, inner: string) => {
    const bar = inner.indexOf("|");
    return bar >= 0 ? inner.slice(bar + 1) : inner.startsWith("!") ? `@${inner.slice(1)}` : inner;
  })).trim();
  return text ? cut(context, text, max) : null;
}

/** A link button from a Slack button with an https URL, or null (dropped). */
function linkButton(element: unknown, context: Context): Extract<MessageBlock, { type: "actions" }>["elements"][number] | null {
  if (!isObject(element) || element.type !== "button") return null;
  const href = str(element.url);
  const label = plainText(element.text, context, BLOCK_LIMITS.buttonText);
  if (!href || !label || href.length > BLOCK_LIMITS.linkUrl || !isHttpsUrl(href)) return null;
  return { type: "link", text: label, url: href };
}

function rawSection(markdown: string, context: Context): MessageBlock | null {
  const text = cut(context, markdown.trim(), BLOCK_LIMITS.text);
  return text ? { type: "section", text } : null;
}

/** Slack's field text ("*Label*\nvalue" or one line) as a label and a value. */
function fieldOf(value: unknown, context: Context): { label: string; value: string } | null {
  const raw = isObject(value) ? str(value.text) : null;
  if (!raw) return null;
  const newline = raw.indexOf("\n");
  const head = newline >= 0 ? raw.slice(0, newline) : raw;
  const tail = newline >= 0 ? raw.slice(newline + 1) : "";
  const label = plainText(head.replace(/^\*([^*\n]*)\*$/, "$1"), context, BLOCK_LIMITS.header);
  if (!label) return null;
  // Field values are shown as plain text in a card (not Markdown): links and marks become words.
  return { label, value: tail ? plainText(tail, context, BLOCK_LIMITS.fieldText) ?? "" : "" };
}

/** rich_text elements (one level of styled text runs) as Markdown. */
function richRuns(elements: unknown, context: Context): string {
  if (!Array.isArray(elements)) return "";
  let out = "";
  for (const element of elements.slice(0, 500)) {
    if (!isObject(element)) continue;
    const style = isObject(element.style) ? element.style : {};
    switch (element.type) {
      case "text": {
        let text = escapeMarkdown(str(element.text) ?? "");
        if (!text) break;
        if (style.code === true) text = `\`${(str(element.text) ?? "").replace(/`/g, "'")}\``;
        else {
          if (style.bold === true) text = `**${text}**`;
          if (style.italic === true) text = `_${text}_`;
          if (style.strike === true) text = `~~${text}~~`;
        }
        out += text;
        break;
      }
      case "link": {
        const href = str(element.url) ?? "";
        const label = str(element.text) ?? href;
        out += SAFE_LINK.test(href) ? `[${label.replace(/[[\]]/g, (char) => `\\${char}`)}](${linkTarget(href)})` : escapeMarkdown(label);
        break;
      }
      case "emoji": out += `:${(str(element.name) ?? "").replace(/[^a-z0-9_+-]/gi, "")}:`; break;
      case "user": out += escapeMarkdown(`@${str(element.user_id) ?? "someone"}`); break;
      case "usergroup": out += escapeMarkdown(`@${str(element.usergroup_id) ?? "group"}`); break;
      case "channel": out += escapeMarkdown(`#${str(element.channel_id) ?? "channel"}`); break;
      case "broadcast": {
        const range = str(element.range) ?? "channel";
        if (context.allowChannelMention) context.mentioned = true;
        out += escapeMarkdown(`@${range}`);
        break;
      }
      default: context.dropped += 1;
    }
  }
  return out;
}

/** A `rich_text` block flattened to Markdown (sections, lists, quotes, preformatted). */
function richText(block: Record<string, unknown>, context: Context): string {
  if (!Array.isArray(block.elements)) return "";
  const parts: string[] = [];
  for (const element of block.elements.slice(0, 100)) {
    if (!isObject(element)) continue;
    switch (element.type) {
      case "rich_text_section": parts.push(richRuns(element.elements, context)); break;
      case "rich_text_quote": parts.push(richRuns(element.elements, context).split("\n").map((line) => `> ${line}`).join("\n")); break;
      case "rich_text_preformatted": {
        const raw = Array.isArray(element.elements) ? element.elements.map((item) => isObject(item) ? str(item.text) ?? str(item.url) ?? "" : "").join("") : "";
        parts.push(`\`\`\`\n${raw.replace(/```/g, "'''")}\n\`\`\``);
        break;
      }
      case "rich_text_list": {
        const ordered = element.style === "ordered";
        const indent = typeof element.indent === "number" && element.indent > 0 ? "  ".repeat(Math.min(4, Math.floor(element.indent))) : "";
        const items = Array.isArray(element.elements) ? element.elements.slice(0, 100) : [];
        parts.push(items.map((item, index) => `${indent}${ordered ? `${index + 1}.` : "-"} ${isObject(item) ? richRuns(item.elements, context) : ""}`).join("\n"));
        break;
      }
      default: context.dropped += 1;
    }
  }
  return parts.filter(Boolean).join("\n\n");
}

/** One Block Kit block as Nook blocks (0, 1 or 2: a section with a url button becomes a section and a link). */
function mapBlock(block: unknown, context: Context): MessageBlock[] {
  if (!isObject(block)) { context.dropped += 1; return []; }
  switch (block.type) {
    case "header": {
      const text = plainText(block.text, context, BLOCK_LIMITS.header);
      return text ? [{ type: "header", text }] : (context.dropped += 1, []);
    }
    case "divider": return [{ type: "divider" }];
    case "section": {
      const out: MessageBlock[] = [];
      const text = block.text === undefined ? null : textObject(block.text, context, BLOCK_LIMITS.text);
      const allFields = Array.isArray(block.fields) ? block.fields : [];
      const fields = allFields.slice(0, BLOCK_LIMITS.fields).map((field) => fieldOf(field, context)).filter((field): field is { label: string; value: string } => field !== null);
      context.dropped += Math.max(0, allFields.length - fields.length);
      if (text || fields.length) out.push({ type: "section", ...(text ? { text } : {}), ...(fields.length ? { fields } : {}) });
      if (block.accessory !== undefined) {
        const link = linkButton(block.accessory, context);
        if (link) out.push({ type: "actions", elements: [link] });
        else context.dropped += 1;
      }
      if (!out.length) context.dropped += 1;
      return out;
    }
    case "context": {
      const elements = Array.isArray(block.elements) ? block.elements : [];
      const lines: string[] = [];
      for (const element of elements.slice(0, BLOCK_LIMITS.contextItems)) {
        const line = isObject(element) && (element.type === "mrkdwn" || element.type === "plain_text") ? plainText(element, context, BLOCK_LIMITS.text) : null;
        if (line) lines.push(line);
        else context.dropped += 1;
      }
      context.dropped += Math.max(0, elements.length - BLOCK_LIMITS.contextItems);
      return lines.length ? [{ type: "context", elements: lines }] : [];
    }
    case "actions": {
      const elements = Array.isArray(block.elements) ? block.elements : [];
      const links = elements.map((element) => linkButton(element, context)).filter((link) => link !== null);
      context.dropped += elements.length - links.length;
      const kept = links.slice(0, BLOCK_LIMITS.actionsPerBlock);
      context.dropped += links.length - kept.length;
      return kept.length ? [{ type: "actions", elements: kept }] : [];
    }
    case "rich_text": {
      const section = rawSection(richText(block, context), context);
      return section ? [section] : (context.dropped += 1, []);
    }
    default:
      // image, input, video, file, call, unknown: not shown.
      context.dropped += 1;
      return [];
  }
}

const COLOR_TONES: Record<string, { tone: StatusTone; word: string }> = { good: { tone: "success", word: "Good" }, warning: { tone: "warning", word: "Warning" }, danger: { tone: "danger", word: "Danger" } };

/** One legacy attachment as Nook blocks. */
function mapAttachment(attachment: unknown, context: Context): MessageBlock[] {
  if (!isObject(attachment)) { context.dropped += 1; return []; }
  const out: MessageBlock[] = [];
  const title = plainText(attachment.title, context, BLOCK_LIMITS.header);
  const color = str(attachment.color)?.toLowerCase() ?? null;
  const tone = color ? COLOR_TONES[color] : undefined;
  const pretext = str(attachment.pretext);
  if (pretext) { const section = rawSection(mrkdwnToMarkdown(pretext, context, true), context); if (section) out.push(section); }
  // The colour as a status pill: labelled with the title when there is one that fits (the title then
  // shows once, coloured: "Danger" alone read oddly above it), else with its own word above the title.
  const link = str(attachment.title_link);
  const toned = tone && (STATUS_TONES as readonly string[]).includes(tone.tone) ? tone : undefined;
  const titledPill = Boolean(toned && title && !(link && SAFE_LINK.test(link)) && title.length <= BLOCK_LIMITS.statusLabel);
  if (toned) out.push({ type: "status", tone: toned.tone, label: titledPill ? title! : toned.word });
  if (title && !titledPill) {
    if (link && SAFE_LINK.test(link)) out.push({ type: "section", text: cut(context, `**[${title.replace(/[[\]]/g, (char) => `\\${char}`)}](${linkTarget(link)})**`, BLOCK_LIMITS.text) });
    else out.push({ type: "header", text: title });
  }
  const text = str(attachment.text);
  if (text) { const section = rawSection(mrkdwnToMarkdown(text, context, true), context); if (section) out.push(section); }
  const rawFields = Array.isArray(attachment.fields) ? attachment.fields : [];
  const fields: Array<{ label: string; value: string }> = [];
  for (const field of rawFields) {
    if (!isObject(field)) { context.dropped += 1; continue; }
    const label = plainText(field.title, context, BLOCK_LIMITS.header);
    const value = str(field.value);
    if (!label && !value) { context.dropped += 1; continue; }
    fields.push({ label: label ?? "—", value: value ? plainText(value, context, BLOCK_LIMITS.fieldText) ?? "" : "" });
  }
  for (let start = 0; start < fields.length; start += BLOCK_LIMITS.fields) out.push({ type: "section", fields: fields.slice(start, start + BLOCK_LIMITS.fields) });
  if (Array.isArray(attachment.blocks)) for (const block of attachment.blocks.slice(0, BLOCK_LIMITS.blocks)) out.push(...mapBlock(block, context));
  if (Array.isArray(attachment.actions)) {
    const links = attachment.actions.map((action) => isObject(action) ? linkButton({ ...action, type: "button", text: action.text }, context) : null).filter((item) => item !== null);
    context.dropped += attachment.actions.length - links.length;
    for (let start = 0; start < links.length; start += BLOCK_LIMITS.actionsPerBlock) out.push({ type: "actions", elements: links.slice(start, start + BLOCK_LIMITS.actionsPerBlock) });
  }
  const footer = plainText(attachment.footer, context, BLOCK_LIMITS.text);
  if (footer) out.push({ type: "context", elements: [footer] });
  for (const key of ["image_url", "thumb_url", "author_icon", "footer_icon"]) if (str(attachment[key])) context.dropped += 1;
  if (!out.length && !str(attachment.fallback)) context.dropped += 1;
  return out;
}

/** The blocks within every cap: per-block validity, 50 blocks, 25 links, 64 KiB. */
function fitBlocks(blocks: MessageBlock[], context: Context): MessageBlock[] {
  let kept: MessageBlock[] = [];
  let links = 0;
  for (const block of blocks) {
    if (kept.length >= BLOCK_LIMITS.blocks) { context.dropped += 1; continue; }
    if (!messageBlockSchema.safeParse(block).success) { context.dropped += 1; continue; }
    if (block.type === "actions") {
      const room = BLOCK_LIMITS.actionsPerMessage - links;
      if (room <= 0) { context.dropped += block.elements.length; continue; }
      const elements = block.elements.slice(0, room);
      context.dropped += block.elements.length - elements.length;
      links += elements.length;
      kept.push({ ...block, elements });
      continue;
    }
    kept.push(block);
  }
  while (kept.length && new TextEncoder().encode(JSON.stringify(kept)).length > BLOCK_LIMITS.bytes) {
    kept = kept.slice(0, -1);
    context.dropped += 1;
  }
  return parseMessageBlocks(kept).ok ? kept : [];
}

/**
 * Maps a parsed Slack payload. Returns null when it is not a JSON object (the caller answers
 * `invalid_payload`). An empty result (no markdown, no blocks) is the caller's `no_text`.
 */
export function mapSlackPayload(payload: unknown, options: SlackMapOptions): SlackMapResult | null {
  if (!isObject(payload)) return null;
  const context: Context = { ...options, dropped: 0, truncated: 0, mentioned: false, sentinel: `\u0000${crypto.randomUUID()}\u0000` };
  const fromBlocks = Array.isArray(payload.blocks) ? payload.blocks.slice(0, 200).flatMap((block) => mapBlock(block, context)) : [];
  if (Array.isArray(payload.blocks) && payload.blocks.length > 200) context.dropped += payload.blocks.length - 200;
  const fromAttachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 50).flatMap((attachment) => mapAttachment(attachment, context)) : [];
  if (Array.isArray(payload.attachments) && payload.attachments.length > 50) context.dropped += payload.attachments.length - 50;
  const blocks = fitBlocks(neutralizeBlocks([...fromBlocks, ...(fromBlocks.length && fromAttachments.length ? [{ type: "divider" } as MessageBlock] : []), ...fromAttachments]), context);
  const raw = str(payload.text) ?? "";
  // With blocks shown, `text` is only Slack's notification fallback (not shown, as in Slack).
  const showText = !fromBlocks.length;
  let markdown = "";
  if (showText && raw.trim()) {
    const converted = mrkdwnToMarkdown(cut(context, raw, MESSAGE_LIMITS.body), context, false).trim();
    // Neutralised as a whole, then the mapper's own @channel token (and nothing else) put back.
    markdown = cut(context, neutralizeMentionSyntax(converted).split(context.sentinel).join(`@[channel](channel:${context.channelId})`), MESSAGE_LIMITS.body);
  }
  const username = str(payload.username);
  const icon = str(payload.icon_emoji);
  return {
    markdown, blocks, droppedParts: context.dropped, truncated: context.truncated, channelMention: context.mentioned && options.allowChannelMention,
    username: username && username.length <= 200 ? username : null,
    iconEmoji: icon && /^:[a-z0-9_+-]{1,64}:$/i.test(icon) ? icon.slice(1, -1).toLowerCase() : null
  };
}
