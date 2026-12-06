import * as z from "zod/v4";

/**
 * `nook.blocks/v1` (docs/plan/MESSAGES.md §5.5, D1504): the display cards keys and integrations post
 * beside a message's text. Pure validation, no remote content: no images, and nothing fetched by the
 * server. Every object is strict (an unknown key or block type is refused with its path), and the
 * whole list is capped at 50 blocks and 64 KiB serialized. Versioned and additive: MSG-D (§9.1, D1570)
 * added `actions` under the same name: up to 5 elements per block and 25 per message, each a `button`
 * (an `actionId` unique within the message, a `value` the server keeps and hands back on a click) or a
 * `link` (https only). Buttons are accepted only on messages posted with a key (the service checks);
 * an incoming webhook's card carries link buttons only.
 *
 * People never author blocks (the composer sends Markdown); `text` stays required next to them, and
 * `blocksToText` is the plain projection search, notifications, and other agents read.
 */

export const MESSAGE_BLOCKS_VERSION = "nook.blocks/v1";
export const BLOCK_LIMITS = {
  blocks: 50,
  bytes: 65_536,
  text: 3_000,
  header: 150,
  fields: 10,
  fieldText: 2_000,
  contextItems: 10,
  tableColumns: 20,
  tableRows: 100,
  cell: 500,
  code: 20_000,
  listItems: 50,
  listItem: 1_000,
  statusLabel: 80,
  language: 30,
  /** `actions` (MSG-D, D1570). */
  actionsPerBlock: 5,
  actionsPerMessage: 25,
  buttonText: 75,
  actionId: 64,
  actionValue: 2_000,
  confirmTitle: 75,
  confirmText: 300,
  linkUrl: 2_048
} as const;

export const STATUS_TONES = ["neutral", "success", "warning", "danger", "info"] as const;
export type StatusTone = typeof STATUS_TONES[number];

const text = (max: number) => z.string().min(1).max(max);

const header = z.strictObject({ type: z.literal("header"), text: text(BLOCK_LIMITS.header) });
const field = z.strictObject({ label: text(BLOCK_LIMITS.header), value: z.string().max(BLOCK_LIMITS.fieldText) });
/** Markdown text, optionally with label/value fields (a definition grid). */
const section = z.strictObject({
  type: z.literal("section"),
  text: z.string().max(BLOCK_LIMITS.text).optional(),
  fields: z.array(field).min(1).max(BLOCK_LIMITS.fields).optional()
}).refine((block) => Boolean(block.text) || Boolean(block.fields?.length), { message: "A section needs text or fields" });
const divider = z.strictObject({ type: z.literal("divider") });
/** Small muted lines under a card ("Deployed by CI · 2 min"). */
const context = z.strictObject({ type: z.literal("context"), elements: z.array(text(BLOCK_LIMITS.text)).min(1).max(BLOCK_LIMITS.contextItems) });
const table = z.strictObject({
  type: z.literal("table"),
  columns: z.array(text(BLOCK_LIMITS.cell)).min(1).max(BLOCK_LIMITS.tableColumns),
  rows: z.array(z.array(z.union([z.string().max(BLOCK_LIMITS.cell), z.number(), z.boolean(), z.null()])).max(BLOCK_LIMITS.tableColumns)).max(BLOCK_LIMITS.tableRows)
}).refine((block) => block.rows.every((row) => row.length === block.columns.length), { message: "Every row needs one cell per column", path: ["rows"] });
const code = z.strictObject({ type: z.literal("code"), text: z.string().min(1).max(BLOCK_LIMITS.code), language: z.string().regex(/^[a-z0-9+#.-]{1,30}$/i).optional() });
const list = z.strictObject({ type: z.literal("list"), style: z.enum(["bullet", "number"]).optional(), items: z.array(text(BLOCK_LIMITS.listItem)).min(1).max(BLOCK_LIMITS.listItems) });
const status = z.strictObject({ type: z.literal("status"), tone: z.enum(STATUS_TONES), label: text(BLOCK_LIMITS.statusLabel) });

export const ACTION_ID = /^[A-Za-z0-9_.:-]+$/;
export const BUTTON_STYLES = ["primary", "danger"] as const;
/** An https URL without credentials (a link button opens it through the app's external-link sheet). */
export const isHttpsUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.hostname.length > 0;
  } catch {
    return false;
  }
};
/** A button whose click comes back to the card's author as a `block_action` event (D1570). */
const button = z.strictObject({
  type: z.literal("button"),
  text: text(BLOCK_LIMITS.buttonText),
  actionId: z.string().min(1).max(BLOCK_LIMITS.actionId).regex(ACTION_ID),
  value: z.string().max(BLOCK_LIMITS.actionValue).optional(),
  style: z.enum(BUTTON_STYLES).optional(),
  confirm: z.strictObject({ title: text(BLOCK_LIMITS.confirmTitle), text: text(BLOCK_LIMITS.confirmText) }).optional()
});
const link = z.strictObject({
  type: z.literal("link"),
  text: text(BLOCK_LIMITS.buttonText),
  url: z.string().max(BLOCK_LIMITS.linkUrl).refine(isHttpsUrl, { message: "A link button needs an https URL" })
});
const actions = z.strictObject({ type: z.literal("actions"), elements: z.array(z.discriminatedUnion("type", [button, link])).min(1).max(BLOCK_LIMITS.actionsPerBlock) });

export const BLOCK_TYPES = ["header", "section", "divider", "context", "table", "code", "list", "status", "actions"] as const;
export type MessageBlockType = typeof BLOCK_TYPES[number];

export const messageBlockSchema = z.discriminatedUnion("type", [header, section, divider, context, table, code, list, status, actions]);
export type MessageBlock = z.infer<typeof messageBlockSchema>;
export type ActionElement = z.infer<typeof button> | z.infer<typeof link>;
export type ButtonElement = z.infer<typeof button>;

/** Every action element of a card, in order. */
export const actionElements = (blocks: readonly MessageBlock[]): ActionElement[] =>
  blocks.flatMap((block) => block.type === "actions" ? block.elements : []);

/** Whether a card has a `button` (only keys may post those, D1570). */
export const hasButtons = (blocks: readonly MessageBlock[] | null | undefined) => Boolean(blocks?.some((block) => block.type === "actions" && block.elements.some((element) => element.type === "button")));

/** The card's button with this `actionId`, or null. */
export const findButton = (blocks: readonly MessageBlock[] | null | undefined, actionId: string): ButtonElement | null => {
  for (const element of actionElements(blocks ?? [])) if (element.type === "button" && element.actionId === actionId) return element;
  return null;
};

/** The list as posted: at most 50 blocks and 64 KiB of JSON; at most 25 action elements, each button's `actionId` used once. */
export const messageBlocksSchema = z.array(messageBlockSchema).max(BLOCK_LIMITS.blocks).superRefine((blocks, ctx) => {
  const bytes = new TextEncoder().encode(JSON.stringify(blocks)).length;
  if (bytes > BLOCK_LIMITS.bytes) ctx.addIssue({ code: "custom", message: `Blocks are limited to ${BLOCK_LIMITS.bytes} bytes (got ${bytes})` });
  const elements = actionElements(blocks);
  if (elements.length > BLOCK_LIMITS.actionsPerMessage) ctx.addIssue({ code: "custom", message: `A message has at most ${BLOCK_LIMITS.actionsPerMessage} buttons and links` });
  const seen = new Set<string>();
  blocks.forEach((block, index) => {
    if (block.type !== "actions") return;
    block.elements.forEach((element, position) => {
      if (element.type !== "button") return;
      if (seen.has(element.actionId)) ctx.addIssue({ code: "custom", path: [index, "elements", position, "actionId"], message: "Each button's actionId must be unique within the message" });
      seen.add(element.actionId);
    });
  });
});

/** Validates blocks: the parsed list, or the issues (each with its path, "2.rows: …"). */
export function parseMessageBlocks(value: unknown): { ok: true; blocks: MessageBlock[] } | { ok: false; issues: string[] } {
  const parsed = messageBlocksSchema.safeParse(value);
  if (parsed.success) return { ok: true, blocks: parsed.data };
  return { ok: false, issues: parsed.error.issues.map((issue) => issue.path.length ? `${issue.path.map(String).join(".")}: ${issue.message}` : issue.message) };
}

const cellText = (cell: string | number | boolean | null) => cell === null ? "" : String(cell);

/**
 * The blocks as plain text, one block per paragraph: headers and sections as written, fields as
 * "Label: value", tables as tab-separated lines, lists with "- " or "1. ", status as "[label]".
 */
export function blocksToText(blocks: readonly MessageBlock[], options: { buttons?: boolean; skipHeader?: (text: string) => boolean } = {}): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "header": if (!options.skipHeader?.(block.text)) parts.push(block.text); break;
      case "section": parts.push([block.text ?? "", ...(block.fields ?? []).map((item) => `${item.label}: ${item.value}`)].filter(Boolean).join("\n")); break;
      case "divider": break;
      case "context": parts.push(block.elements.join(" · ")); break;
      case "table": parts.push([block.columns.join("\t"), ...block.rows.map((row) => row.map(cellText).join("\t"))].join("\n")); break;
      case "code": parts.push(block.text); break;
      case "list": parts.push(block.items.map((item, index) => block.style === "number" ? `${index + 1}. ${item}` : `- ${item}`).join("\n")); break;
      case "status": parts.push(`[${block.label}]`); break;
      // Buttons and links by their labels: "[Approve] [Reject]".
      case "actions": if (options.buttons !== false) parts.push(block.elements.map((element) => `[${element.text}]`).join(" ")); break;
    }
  }
  return parts.filter((part) => part.length > 0).join("\n\n");
}
