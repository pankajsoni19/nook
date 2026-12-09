import type { Migration } from "../types";
import { messagesMigration } from "../172_messages";
import { messagesReachMigration } from "../173_messages_reach";
import { reactionsEmojiKeysMigration } from "../174_reactions_emoji_keys";
import { messagesFilesPinsMigration } from "../175_messages_files_pins";
import { messagesWebhooksMigration } from "../176_messages_webhooks";
import { messagesAgentsMigration } from "../177_messages_agents";
import { messagesActivitySeqMigration } from "../178_messages_activity_seq";
import { messagesFileNamesSearchMigration } from "../179_messages_file_names_search";
import { messagesAuditIndexesMigration } from "../180_messages_audit_indexes";

/** Lane-owned migration list (docs/plan/MESSAGES.md, migrations 172–189): the lane appends its migrations here, in id order. */
export const messagesMigrations: Migration[] = [messagesMigration, messagesReachMigration, reactionsEmojiKeysMigration, messagesFilesPinsMigration, messagesWebhooksMigration, messagesAgentsMigration, messagesActivitySeqMigration, messagesFileNamesSearchMigration, messagesAuditIndexesMigration];
