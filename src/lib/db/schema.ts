/**
 * Schéma SQLite (Drizzle ORM) — source de vérité de l'historique.
 *
 * Les identifiants de conversation sont des UUID texte ; les messages utilisent
 * un entier auto-incrémenté, ce qui garantit un ordre chronologique stable même
 * lorsque deux messages sont créés dans la même milliseconde.
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  /** Horodatages Unix en millisecondes. */
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const messages = sqliteTable(
  "messages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** Seuls les messages utilisateur et assistant sont persistés. */
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("messages_conversation_id_idx").on(table.conversationId, table.id),
  ],
);

export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
