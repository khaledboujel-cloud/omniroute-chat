import { defineConfig } from "drizzle-kit";

/**
 * Configuration drizzle-kit (génération des migrations versionnées).
 *   npm run db:generate  → crée un fichier SQL dans ./drizzle
 *   npm run db:migrate   → applique les migrations à la base locale
 *
 * L'application applique aussi les migrations automatiquement au démarrage
 * (voir src/lib/db/index.ts) : aucune commande manuelle n'est requise.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_PATH?.trim() || "./data/chat.db",
  },
});
