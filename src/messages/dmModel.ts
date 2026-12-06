import { isDmKind, MESSAGE_LIMITS, type ChannelKind, type ChannelSummary, type MessageAuthor } from "../../shared/messages";

/**
 * DMs and group DMs in the client (docs/plan/MESSAGES.md §7.2, D1537). Pure. The list splits your
 * conversations into Channels (by name) and Direct messages (newest activity first, as Slack does),
 * a DM is named by its other people ("Asha Patel", yourself "(you)" in notes to self), and the people
 * picker's chips, limit and keys live here.
 */

type Listed = Pick<ChannelSummary, "id" | "kind" | "name"> & { lastSeq?: number; activitySeq?: number; starred?: boolean };

/**
 * A DM's place in the list (D1562): the newest of its last message and the moment you opened it, so a
 * just-opened empty DM keeps its place after a reload (the server's `activitySeq`; `lastSeq` carries a
 * local bump made before the server knew, bumpOpened).
 */
export const dmActivity = (item: { lastSeq?: number; activitySeq?: number }) => Math.max(item.activitySeq ?? 0, item.lastSeq ?? 0);

/** Your conversations as the list shows them: channels by name, then DMs by newest activity (ties: newest created first). */
export function splitConversations<T extends Listed>(list: readonly T[]): { channels: T[]; dms: T[] } {
  const channels: T[] = [];
  const dms: T[] = [];
  for (const item of list) (isDmKind(item.kind) ? dms : channels).push(item);
  // Ties (no activity yet): the newer conversation first (ids are time-ordered UUIDv7s).
  dms.sort((left, right) => dmActivity(right) - dmActivity(left) || right.id.localeCompare(left.id));
  return { channels, dms };
}

/**
 * The list's sections (D1558): Starred (channels and DMs together, channels first by name, then DMs by
 * activity) only when something is starred, then Channels and Direct messages without the starred ones.
 */
export function listSections<T extends Listed>(list: readonly T[]): { starred: T[]; channels: T[]; dms: T[] } {
  const starred = splitConversations(list.filter((item) => item.starred));
  const rest = splitConversations(list.filter((item) => !item.starred));
  return { starred: [...starred.channels, ...starred.dms], channels: rest.channels, dms: rest.dms };
}

/** The list's order (Alt+↑/↓ walks it): starred, channels, then DMs. */
export function conversationOrder<T extends Listed>(list: readonly T[]): T[] {
  const { starred, channels, dms } = listSections(list);
  return [...starred, ...channels, ...dms];
}

/**
 * A conversation's name for people: a channel's `#name` is drawn by the caller with its icon, so this
 * is the bare name; a DM's is its other people ("Asha Patel, Bo Lee"), notes to self "Your name (you)".
 */
export function conversationTitle(conversation: { kind: ChannelKind; name: string; title?: string; people?: readonly MessageAuthor[] }, me: string): string {
  if (!isDmKind(conversation.kind)) return conversation.name;
  const people = conversation.people ?? [];
  if (people.length === 1 && people[0]!.id === me) return `${people[0]!.name} (you)`;
  const others = people.filter((person) => person.id !== me);
  if (others.length) return others.map((person) => person.name).join(", ");
  return conversation.title || "Direct message";
}

/** Whether a DM is your notes to self (only you in it). */
export const isSelfDm = (conversation: { kind: ChannelKind; people?: readonly MessageAuthor[] }, me: string) =>
  conversation.kind === "dm" && (conversation.people ?? []).length === 1 && conversation.people![0]!.id === me;

/** The composer's placeholder: "Message #general", "Message Asha Patel", "Jot something down" (notes to self). */
export function composerPlaceholder(conversation: { kind: ChannelKind; name: string; title?: string; people?: readonly MessageAuthor[] }, me: string): string {
  if (!isDmKind(conversation.kind)) return `Message #${conversation.name}`;
  if (isSelfDm(conversation, me)) return "Jot something down";
  // A 1:1 DM: the first name ("Message Priya"), so the placeholder fits a phone's box (review C).
  const others = (conversation.people ?? []).filter((person) => person.id !== me);
  // A bot keeps its whole name ("Message Deploy Bot", MSG-D): its first word is rarely a name.
  if (conversation.kind === "dm" && others.length === 1) return others[0]!.kind === "integration" ? `Message ${others[0]!.name}` : `Message ${others[0]!.name.trim().split(/\s+/)[0] || others[0]!.name}`;
  return `Message ${conversation.people && conversation.people.length > 3 ? `${conversation.people.length} people` : conversationTitle(conversation, me)}`;
}

/** The DM intro's line at the start of its history (Slack's wording). */
/** The bot a 1:1 DM is with (MSG-D, D1573), or null. */
export function dmBot(conversation: { kind: ChannelKind; people?: readonly MessageAuthor[] }, me: string): MessageAuthor | null {
  if (conversation.kind !== "dm") return null;
  const others = (conversation.people ?? []).filter((person) => person.id !== me);
  return others.length === 1 && others[0]!.kind === "integration" ? others[0]! : null;
}

export function dmIntroText(conversation: { kind: ChannelKind; name: string; title?: string; people?: readonly MessageAuthor[] }, me: string): { title: string; text: string } {
  if (isSelfDm(conversation, me)) return { title: "This is your space", text: "Draft messages, list your to-dos, or keep links and files handy. Only you can see what you write here." };
  const title = conversationTitle(conversation, me);
  // A DM with a bot (D1573): say plainly that it reads what you write.
  if (dmBot(conversation, me)) return { title, text: `This is your conversation with ${title}. It can read what you write here.` };
  return conversation.kind === "group_dm"
    ? { title, text: `This is the very beginning of your conversation with ${title}.` }
    : { title, text: `This is the very beginning of your direct message history with ${title}.` };
}

/** A count badge's text (99+ past 99). */
export const countLabel = (count: number) => count > 99 ? "99+" : String(count);

// ---------------------------------------------------------------- the people picker

/** The "New message" picker's history layer (DmPicker.tsx, loaded when opened). */
export const DM_LAYER = "messages.dm";

/** At most this many other people in one conversation (D1537). */
export const PICKER_MAX = MESSAGE_LIMITS.dmOthersMax;

export type PickerState = { chosen: MessageAuthor[] };

/** Adds a person (once; never past the limit). */
export function addChosen(chosen: readonly MessageAuthor[], person: MessageAuthor): MessageAuthor[] {
  if (chosen.some((item) => item.id === person.id) || chosen.length >= PICKER_MAX) return [...chosen];
  return [...chosen, person];
}

export const removeChosen = (chosen: readonly MessageAuthor[], id: string) => chosen.filter((item) => item.id !== id);

/**
 * Adds a person or a bot (MSG-D, D1573): a conversation with a bot is one-to-one, so choosing a bot
 * takes the people out, and choosing a person takes the bot out, saying so.
 */
export function chooseWithBots(chosen: readonly MessageAuthor[], pick: MessageAuthor): { chosen: MessageAuthor[]; note: string | null } {
  if (chosen.some((item) => item.id === pick.id)) return { chosen: [...chosen], note: null };
  const bot = chosen.find((item) => item.kind === "integration");
  if (pick.kind === "integration") {
    const people = chosen.filter((item) => item.id !== pick.id);
    if (!people.length) return { chosen: [pick], note: null };
    const names = people.map((item) => item.name);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return { chosen: [pick], note: `A conversation with a bot is one-to-one, so ${list} ${names.length === 1 ? "was" : "were"} taken out.` };
  }
  if (bot) return { chosen: [pick], note: `${bot.name} was taken out: a conversation with a bot is one-to-one.` };
  return { chosen: addChosen(chosen, pick), note: null };
}

/** The search results without the people already chosen. */
export const pickerResults = (people: readonly MessageAuthor[], chosen: readonly MessageAuthor[]) => people.filter((person) => !chosen.some((item) => item.id === person.id));

/** With nothing typed, at most this many bots before "Show all". */
export const PICKER_BOTS_SHOWN = 3;

/** How well a name matches what was typed: 0 exact, 1 starts with it, 2 a word starts with it, 3 contains it, 4 matched by the server otherwise. */
export function matchRank(name: string, query: string): number {
  const text = name.toLowerCase();
  const typed = query.trim().toLowerCase();
  if (!typed) return 4;
  if (text === typed) return 0;
  if (text.startsWith(typed)) return 1;
  if (text.split(/[\s._-]+/).some((word) => word.startsWith(typed))) return 2;
  return text.includes(typed) ? 3 : 4;
}

/**
 * The picker's list (review MSG-D B7): with nothing typed, the Bots group FIRST (at most 3 until "Show
 * all") and people after; typing, one list merged by match quality (the server's order breaks ties),
 * bots marked by their badge. `order` is the keyboard order.
 */
export function pickerList(people: readonly MessageAuthor[], bots: readonly MessageAuthor[], query: string, allBots: boolean): { groups: Array<{ label: string | null; items: MessageAuthor[] }>; order: MessageAuthor[]; hiddenBots: number } {
  if (!query.trim()) {
    const shownBots = allBots ? [...bots] : bots.slice(0, PICKER_BOTS_SHOWN);
    const groups = [...(shownBots.length ? [{ label: "Bots", items: shownBots }] : []), ...(people.length ? [{ label: shownBots.length ? "People" : null, items: [...people] }] : [])];
    return { groups, order: groups.flatMap((group) => group.items), hiddenBots: bots.length - shownBots.length };
  }
  const merged = [...people, ...bots].map((item, index) => ({ item, index, rank: matchRank(item.name, query) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index).map((entry) => entry.item);
  return { groups: merged.length ? [{ label: null, items: merged }] : [], order: merged, hiddenBots: 0 };
}

/**
 * What a key in the picker's search box does: move the highlight, add the highlighted person, open the
 * conversation (Enter with nothing typed and someone chosen), remove the last chip (Backspace in an
 * empty box), or nothing.
 */
export function pickerKeyAction(key: string, state: { query: string; results: number; chosen: number; full: boolean }): "down" | "up" | "add" | "open" | "remove-last" | null {
  if (key === "ArrowDown") return state.results ? "down" : null;
  if (key === "ArrowUp") return state.results ? "up" : null;
  if (key === "Enter") {
    if (state.query.trim() && state.results && !state.full) return "add";
    if (!state.query.trim() && state.chosen > 0) return "open";
    return null;
  }
  if (key === "Backspace" && state.query === "" && state.chosen > 0) return "remove-last";
  return null;
}

/** The picker's line under the search: who it will open, or the limit. */
export function pickerHint(chosen: readonly MessageAuthor[]): string {
  if (chosen.length >= PICKER_MAX) return `That's the most: a conversation has at most ${PICKER_MAX} other people.`;
  if (!chosen.length) return "One person for a direct message, or several for a group.";
  if (chosen[0]!.kind === "integration") return "A conversation with a bot. Enter with an empty search opens it.";
  return chosen.length === 1 ? "Enter with an empty search opens the conversation." : `A group of ${chosen.length + 1} with you. Enter with an empty search opens it.`;
}
