/**
 * Couche d'accès aux données : seul module qui lit et écrit les tables
 * `conversations` et `messages`. Les routes API et la génération de titre
 * passent toutes par ici, ce qui garantit une seule source de vérité.
 *
 * Toutes les fonctions sont synchrones (better-sqlite3).
 */
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import type {
  ConversationDetail,
  ConversationMessage,
  ConversationSummary,
  PersistedRole,
} from "../types";
import { getDb } from "./index";
import {
  conversations,
  messages,
  type ConversationRow,
  type MessageRow,
} from "./schema";

function toSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toMessage(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt,
  };
}

/** Échappe les jokers LIKE (% et _) et l'anti-slash pour une recherche littérale. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Liste les conversations, de la plus récemment active à la plus ancienne.
 * Si `query` est fourni, filtre sur le titre OU le contenu des messages.
 */
export function listConversations(query = ""): ConversationSummary[] {
  const db = getDb();
  const term = query.trim();

  if (!term) {
    return db
      .select()
      .from(conversations)
      .orderBy(desc(conversations.updatedAt), desc(conversations.createdAt))
      .all()
      .map(toSummary);
  }

  const pattern = `%${escapeLike(term)}%`;
  const matches = or(
    sql`${conversations.title} LIKE ${pattern} ESCAPE '\\'`,
    sql`EXISTS (
      SELECT 1 FROM ${messages}
      WHERE ${messages.conversationId} = ${conversations.id}
        AND ${messages.content} LIKE ${pattern} ESCAPE '\\'
    )`,
  );

  return db
    .select()
    .from(conversations)
    .where(matches)
    .orderBy(desc(conversations.updatedAt), desc(conversations.createdAt))
    .all()
    .map(toSummary);
}

/** Retourne une conversation (sans ses messages) ou null. */
export function getConversation(id: string): ConversationSummary | null {
  const row = getDb()
    .select()
    .from(conversations)
    .where(eq(conversations.id, id))
    .get();
  return row ? toSummary(row) : null;
}

/** Retourne les messages d'une conversation, dans l'ordre chronologique. */
export function getMessages(conversationId: string): ConversationMessage[] {
  return getDb()
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.id))
    .all()
    .map(toMessage);
}

/** Retourne une conversation et ses messages, ou null si elle n'existe pas. */
export function getConversationDetail(id: string): ConversationDetail | null {
  const conversation = getConversation(id);
  if (!conversation) return null;
  return { conversation, messages: getMessages(id) };
}

/** Crée une conversation avec un titre initial (typiquement le titre de repli). */
export function createConversation(input: {
  id: string;
  title: string;
}): ConversationSummary {
  const now = Date.now();
  const row: ConversationRow = {
    id: input.id,
    title: input.title,
    createdAt: now,
    updatedAt: now,
  };
  getDb().insert(conversations).values(row).run();
  return toSummary(row);
}

/**
 * Ajoute un message et met à jour `updatedAt` de la conversation, dans une
 * même transaction. L'ordre d'insertion (id auto-incrémenté) fait foi.
 */
export function addMessage(
  conversationId: string,
  role: PersistedRole,
  content: string,
): ConversationMessage {
  const now = Date.now();
  return getDb().transaction((tx) => {
    const inserted = tx
      .insert(messages)
      .values({ conversationId, role, content, createdAt: now })
      .returning({ id: messages.id })
      .get();
    if (!inserted) {
      throw new Error("Insertion du message impossible.");
    }
    tx.update(conversations)
      .set({ updatedAt: now })
      .where(eq(conversations.id, conversationId))
      .run();
    return { id: inserted.id, role, content, createdAt: now };
  });
}

/**
 * Renomme une conversation. N'altère pas `updatedAt` : renommer ne doit pas
 * changer l'ordre d'activité de l'historique.
 */
export function renameConversation(
  id: string,
  title: string,
): ConversationSummary | null {
  const row = getDb()
    .update(conversations)
    .set({ title })
    .where(eq(conversations.id, id))
    .returning()
    .get();
  return row ? toSummary(row) : null;
}

/**
 * Remplace le titre uniquement s'il vaut encore `expectedTitle` (compare-and-set).
 * Protège contre l'écrasement d'un renommage manuel par la génération IA.
 */
export function compareAndSetTitle(
  id: string,
  expectedTitle: string,
  newTitle: string,
): boolean {
  const row = getDb()
    .update(conversations)
    .set({ title: newTitle })
    .where(and(eq(conversations.id, id), eq(conversations.title, expectedTitle)))
    .returning({ id: conversations.id })
    .get();
  return Boolean(row);
}

/** Supprime une conversation et, par cascade, tous ses messages. */
export function deleteConversation(id: string): boolean {
  const row = getDb()
    .delete(conversations)
    .where(eq(conversations.id, id))
    .returning({ id: conversations.id })
    .get();
  return Boolean(row);
}
