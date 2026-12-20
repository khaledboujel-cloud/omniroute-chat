import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* options de configuration */
  cacheComponents: true,
  partialPrefetching: true,
  // Module natif : chargé par Node.js à l'exécution, jamais empaqueté par Turbopack.
  serverExternalPackages: ["better-sqlite3"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
