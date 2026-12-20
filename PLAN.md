# Plan d'architecture — OmniRoute Chat

Application de chat IA en français, construite avec **Next.js (App Router) + TypeScript + Tailwind CSS**.
OmniRoute sert de backend d'inférence unique (API compatible OpenAI) ; le navigateur ne parle **jamais**
directement à OmniRoute et ne voit **jamais** la clé API.

## 1. Principes

1. **La clé reste côté serveur.** `OMNIROUTE_BASE_URL` et `OMNIROUTE_API_KEY` vivent dans `.env.local`
   (non versionné) et ne sont lues que par les routes API (`src/lib/omniroute.ts`, importé uniquement
   côté serveur). Aucune variable `NEXT_PUBLIC_*`, aucun secret dans le bundle client ou les logs.
2. **Un seul proxy applicatif.** Le client appelle `POST /api/chat` ; la route serveur construit la requête
   OpenAI, ajoute `Authorization: Bearer <clé>` et relaie le flux SSE d'OmniRoute tel quel.
3. **Le streaming de bout en bout.** OmniRoute → route Next.js → `ReadableStream` → `fetch` navigateur →
   parseur SSE → état React. L'annulation (bouton « Arrêter la génération ») se propage : `AbortController`
   client → requête annulée → `request.signal` serveur → `AbortController` amont → lecture OmniRoute annulée.
4. **Erreurs normalisées.** La route renvoie toujours du JSON `{ error: { code, message, detail? } }`
   avec un statut HTTP explicite (401/403, 429, 502, 503, 504…), jamais de page HTML ni de détail interne.
5. **Validation stricte des entrées.** Seuls `model`, `messages`, `temperature`, `max_tokens` sont acceptés
   et revalidés côté serveur ; rien du corps client n'est recopié aveuglément vers OmniRoute.
6. **Socle extensible.** Les passes suivantes (historique SQLite, Markdown, réglages, upload, export)
   s'ajoutent sans remettre en cause le proxy ni le contrat SSE.

## 2. Flux d'une requête de chat

```
Navigateur (Chat.tsx)
  │  POST /api/chat  { model: "auto", messages: [...] }
  ▼
Route serveur (src/app/api/chat/route.ts)
  │  1. même-origine + validation du corps
  │  2. clé lue depuis process.env (src/lib/omniroute.ts)
  │  3. POST {OMNIROUTE_BASE_URL}/chat/completions  { model, messages, stream: true, ... }
  ▼
OmniRoute (localhost:20128/v1) ──► fournisseur gratuit (routage + fallback automatiques)
  │  réponse SSE OpenAI :  data: {"choices":[{"delta":{"content":"..."}}]}
  ▼
Route Next.js  ──►  Response text/event-stream (relais du flux, annulation propagée)
  │
  ▼
Navigateur : SseParser → extraction de delta.content → rendu token par token
```

### Contrat de `POST /api/chat`

| Partie | Détail |
| --- | --- |
| Requête | `{ model?: string (défaut "auto"), messages: {role: "system"\|"user"\|"assistant", content: string}[], temperature?: number (0–2), max_tokens?: number }` |
| Succès | `200`, `Content-Type: text/event-stream`, événements SSE OpenAI relayés (`data: {...}`, `data: [DONE]`) |
| Erreur | Statut 4xx/5xx + `{ "error": { "code": "...", "message": "message clair en français", "detail"?: "..." } }` |

| Code erreur | Statut | Cas |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | Corps JSON invalide, messages vides ou rôle inconnu |
| `AUTH` | 401 | Clé OmniRoute absente ou refusée (401/403 amont) |
| `FORBIDDEN_ORIGIN` | 403 | Requête navigateur d'une autre origine |
| `RATE_LIMIT` | 429 | Quota épuisé chez les fournisseurs (429 amont) |
| `CONFIG` | 500 | `OMNIROUTE_API_KEY` manquante côté serveur |
| `UNREACHABLE` | 502 | OmniRoute injoignable (non démarré, mauvaise URL…) |
| `NO_PROVIDER` | 503 | Aucun fournisseur éligible (503 amont) |
| `TIMEOUT` | 504 | OmniRoute n'a pas répondu à temps |
| `UPSTREAM` | 5xx/amont | Autre erreur renvoyée par OmniRoute |

## 3. Structure des dossiers

```
omniroute-chat/
├─ PLAN.md                      # ce document
├─ README.md                    # installation, OmniRoute, lancement, déploiement
├─ .env.example                 # variables attendues (copier en .env.local)
├─ .env.local                   # secrets locaux (ignoré par Git)
├─ docker-compose.yml           # (passé déploiement) site + OmniRoute
├─ Dockerfile                   # (passé déploiement) image du site
├─ next.config.ts
├─ package.json
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx             # shell HTML, métadonnées, langue fr
│  │  ├─ globals.css            # Tailwind v4 + jetons de thème clair/sombre
│  │  ├─ page.tsx               # page de chat (serveur) → <Chat />
│  │  └─ api/
│  │     ├─ chat/route.ts       # proxy SSE sécurisé vers OmniRoute ✅ MVP
│  │     ├─ models/route.ts     # (passé 2) liste /v1/models relayée
│  │     └─ conversations/…     # (passé 2) CRUD historique SQLite
│  ├─ components/
│  │  ├─ Chat.tsx               # état du chat, streaming, bouton Arrêter ✅ MVP
│  │  └─ icons.tsx              # icônes SVG inline ✅ MVP
│  │  # (passes suivantes) Sidebar.tsx, MessageList.tsx, Markdown.tsx,
│  │  # ModelPicker.tsx, SettingsDialog.tsx, Composer.tsx…
│  └─ lib/
│     ├─ omniroute.ts           # config serveur + mapping d'erreurs amont ✅ MVP
│     ├─ types.ts               # types partagés ✅ MVP
│     ├─ sse.ts                 # parseur SSE + extraction des deltas ✅ MVP
│     ├─ rate-limit.ts          # (passé 2) limitation simple par IP
│     ├─ db.ts / schema.ts      # (passé 2) Drizzle + SQLite
│     └─ export.ts              # (passé 5) export Markdown / JSON
└─ public/
```

## 4. Feuille de route (passes)

- **Passe 1 — MVP (cette passe)** : squelette Next.js + Tailwind, `PLAN.md`, `.env.example`, README minimal,
  proxy `POST /api/chat` en streaming SSE avec clé uniquement serveur, page de chat affichant les tokens
  en temps réel, bouton « Arrêter la génération », gestion d'erreurs de base, `npm run build` + démarrage réel vérifiés.
- **Passe 2 — Historique & modèles** : SQLite (Drizzle), conversations (création, renommage, suppression,
  recherche), titre généré par l'IA, `GET /api/models` + sélecteur (`auto`, `auto/*`), rate limiting,
  régénérer / modifier / copier, bouton « Réessayer ».
- **Passe 3 — Rendu riche** : Markdown + coloration syntaxique + bouton « Copier » par bloc, tableaux,
  listes, KaTeX, message d'accueil et états de chargement soignés.
- **Passe 4 — Personnalisation** : prompt système + presets, température / max tokens, thème clair/sombre/système,
  raccourcis clavier complets, accessibilité, responsive peaufiné.
- **Passe 5 — Fichiers & export** : upload texte/code et images (vision), export Markdown / JSON.
- **Passe 6 — Industrialisation** : Dockerfile, `docker-compose.yml` (site + OmniRoute), README complet,
  tests, commits atomiques.

## 5. Choix techniques

- **Next.js 16 (App Router)** : route handlers Web standard (`Request`/`Response`), runtime Node.js pour le proxy.
- **Tailwind CSS v4** : jetons de thème via variables CSS (`@theme inline`), prêt pour un sélecteur clair/sombre.
- **Parseur SSE maison** (~60 lignes) : aucun SDK côté client, contrôle total de l'annulation et des erreurs.
- **SQLite + Drizzle** (passe 2) : fichier local `data/chat.db`, zéro service externe à héberger.
