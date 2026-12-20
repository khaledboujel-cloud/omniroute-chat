/**
 * Connexion SQLite (better-sqlite3 + Drizzle ORM), côté serveur uniquement.
 *
 * La base est créée automatiquement au premier lancement : le dossier parent
 * est créé si besoin, puis les migrations versionnées de ./drizzle sont
 * appliquées (elles sont idempotentes : les migrations déjà passées sont
 * ignorées grâce à la table __drizzle_migrations).
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema";

export type AppDatabase = BetterSQLite3Database<typeof schema>;

// Cache global : en développement, le hot reload recharge les modules sans
// recréer une connexion à chaque fois.
const globalForDb = globalThis as unknown as { __omnirouteChatDb?: AppDatabase };

/** Chemin de la base : DATABASE_PATH ou ./data/chat.db (relatif au dossier du projet). */
export function getDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  return configured ? path.resolve(configured) : path.join(process.cwd(), "data", "chat.db");
}

/** Retourne la connexion unique à la base, migrée et prête à l'emploi. */
export function getDb(): AppDatabase {
  if (globalForDb.__omnirouteChatDb) return globalForDb.__omnirouteChatDb;

  const dbPath = getDatabasePath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const sqlite = new Database(dbPath);
  // WAL : lectures concurrentes pendant l'écriture ; foreign_keys : cascade
  // de suppression des messages ; busy_timeout : attente douce en cas de verrou.
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");

  const db = drizzle(sqlite, { schema });

  // Applique les migrations versionnées de ./drizzle (aucune action manuelle).
  migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });

  globalForDb.__omnirouteChatDb = db;
  return db;
}
