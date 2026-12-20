# Plan d'architecture — OmniRoute Chat

Application de chat IA en français, construite avec **Next.js (App Router) + TypeScript + Tailwind CSS**.
OmniRoute sert de backend d'inférence unique (API compatible OpenAI) ; le navigateur ne parle **jamais**
directement à OmniRoute et ne voit **jamais** la clé API.

> **État actuel — passe 4 terminée** : chat en streaming SSE, historique persisté en SQLite
> (barre latérale rétractable : création, renommage, suppression, recherche, titre généré par l'IA),
> rendu Markdown complet (GFM, coloration, bouton « Copier », KaTeX), sélecteur de modèles OmniRoute,
> réglages du chat (prompt système + presets, température, max tokens), thème clair/sombre/système,
> raccourcis clavier, proxy sécurisé. Voir la feuille de route en §7.

## 1. Principes

1. **La clé reste côté serveur.** `OMNIROUTE_BASE_URL` et `OMNIROUTE_API_KEY` vivent dans `.env.local`
   (non versionné) et ne sont lues que par le code serveur (`src/lib/omniroute.ts`). Aucune variable
   `NEXT_PUBLIC_*`, aucun secret dans le bundle client ou les logs.
2. **Une seule source de vérité : le serveur.** Les conversations et les messages vivent en SQLite ;
   toutes les lectures/écritures passent par `src/lib/db/conversations.ts` et les routes API. Le client
   ne conserve aucun historique parallèle (ni `localStorage`, ni IndexedDB) : il recharge depuis l'API
   au changement de conversation et au rechargement de la page (`?c=<id>` dans l'URL).
3. **Propriété de l'état côté client.**
   - `Chat.tsx` est l'unique conteneur stateful : liste + recherche, conversation active, messages
     affichés, génération en cours, état de la barre latérale.
   - `Sidebar.tsx` et `MessageList.tsx` sont présentational : props entrantes, callbacks sortants ;
     seul l'état d'interface strictement local (titre en cours d'édition, confirmation de suppression,
     focus) reste chez eux.
   - `src/lib/api-client.ts` centralise les appels HTTP et la lecture des erreurs normalisées.
4. **Le streaming de bout en bout, persisté au passage.** Le serveur relaie le flux SSE d'OmniRoute tout
   en accumulant `choices[0].delta.content`. À la fin du flux (**ou à l'arrêt demandé par l'utilisateur**),
   le texte accumulé est enregistré. Un message assistant vide n'est jamais persisté.
5. **Le titre IA n'est jamais bloquant.** Dès la création de la conversation, un titre de repli dérivé
   du premier message est enregistré. La génération IA part en parallèle du streaming ; son résultat
   remplace le titre (compare-and-set) et est poussé au client par un événement SSE `title` émis
   **après** `[DONE]`. En cas d'échec, le titre de repli reste en base.
6. **Erreurs normalisées.** Toutes les routes renvoient `{ "error": { "code", "message", "detail"? } }`
   avec un statut HTTP explicite, jamais de page HTML ni de détail interne.
7. **Validation stricte des entrées.** Chaque route revalide son corps et ses paramètres ; rien du
   corps client n'est recopié aveuglément vers OmniRoute ou la base.

## 2. Flux d'un message

```
Navigateur (Chat.tsx)
  │  POST /api/chat  { conversationId: null | "<uuid>", content: "..." }
  ▼
Route serveur (src/app/api/chat/route.ts)
  │  1. même-origine + validation
  │  2. configuration OmniRoute lue depuis process.env
  │  3. conversation créée si besoin (titre de repli) + message utilisateur enregistré
  │  4. génération IA du titre lancée EN PARALLÈLE (promesse indépendante du client)
  │  5. historique complet relu en base → POST {OMNIROUTE_BASE_URL}/chat/completions (stream: true)
  ▼
OmniRoute (localhost:20128/v1) ──► fournisseur gratuit (routage + fallback automatiques)
  │  SSE OpenAI : data: {"choices":[{"delta":{"content":"..."}}]} … data: [DONE]
  ▼
Route Next.js
  │  • relaie chaque octet SSE au client
  │  • accumule le texte ; à la fin / à l'annulation : INSERT message assistant (si non vide)
  │  • après [DONE] : attend le titre (borné à 8 s) puis émet `event: title` et ferme le flux
  ▼
Navigateur : SseParser → deltas affichés token par token ; [DONE] libère la saisie ;
             l'événement `title` met à jour la barre latérale et l'en-tête.
```

En-tête `X-Conversation-Id` : présent sur toutes les réponses de `/api/chat` dès que la conversation
existe (succès **et** erreurs 429/502/503…), pour que le client adopte l'identifiant d'une conversation
fraîchement créée même si OmniRoute échoue ensuite.

## 3. API

### `POST /api/chat` — envoyer un message (réponse SSE)

| Partie | Détail |
| --- | --- |
| Requête | `{ conversationId?: string \| null, content: string, model?: string (défaut "auto"), systemPrompt?: string (≤ 8000 car.), temperature?: number (0–2), maxTokens?: integer (1–32768) }` |
| Succès | `200`, `X-Conversation-Id`, `Content-Type: text/event-stream` ; chunks OpenAI relayés, `data: [DONE]`, puis éventuel `event: title` / `data: {"title":"..."}` |
| Erreur | Statut 4xx/5xx + JSON normalisé (et `X-Conversation-Id` si la conversation a été créée) |

Le prompt système éventuel est préfixé à l'historique pour cet appel amont uniquement : il n'est pas
persisté dans les messages de la conversation. `temperature` et `maxTokens` sont transmis à OmniRoute
(`max_tokens`) lorsqu'ils sont fournis.

### `GET /api/models` — modèles disponibles

Relaye `GET {OMNIROUTE_BASE_URL}/models` (clé ajoutée côté serveur) et normalise :
`{ models: [{ id, ownedBy? }], defaultModel: "auto" }`. `auto` est toujours placé en premier, suivi des
variantes `auto/*`, puis des autres modèles filtrés sur un identifiant sûr et dédoublonnés. Réponse
`no-store` ; erreurs normalisées (`CONFIG`, `AUTH`, `UNREACHABLE`, `TIMEOUT`, `UPSTREAM`…).

### `GET /api/conversations?q=…` — historique

Liste `{ conversations: [{ id, title, createdAt, updatedAt }] }`, triée par activité décroissante.
`q` filtre (insensible à la casse ASCII) sur le **titre** ou le **contenu des messages** ; les jokers
SQL `%` et `_` sont échappés.

### `/api/conversations/[id]`

| Méthode | Effet |
| --- | --- |
| `GET` | `{ conversation, messages: [{ id, role, content, createdAt }] }` (ordre chronologique) |
| `PATCH` | `{ title }` → normalise (espaces réduits, 1–80 caractères), retourne `{ conversation }` ; ne modifie pas `updatedAt` |
| `DELETE` | Supprime la conversation et ses messages (cascade) → `204` |

Toutes les mutations (`POST /api/chat`, `PATCH`, `DELETE`) refusent une origine étrangère (403).

### Codes d'erreur

| Code | Statut | Cas |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | JSON invalide, contenu vide, titre vide ou > 80 caractères, id invalide |
| `AUTH` | 401 | Clé OmniRoute refusée (401/403 amont) |
| `FORBIDDEN_ORIGIN` | 403 | Requête navigateur d'une autre origine |
| `NOT_FOUND` | 404 | Conversation inexistante ou supprimée |
| `RATE_LIMIT` | 429 | Quota épuisé chez les fournisseurs (429 amont) |
| `CONFIG` | 500 | `OMNIROUTE_API_KEY` manquante côté serveur |
| `INTERNAL` | 500 | Erreur inattendue (jamais détaillée au client) |
| `UNREACHABLE` | 502 | OmniRoute injoignable (non démarré, mauvaise URL…) |
| `NO_PROVIDER` | 503 | Aucun fournisseur éligible (503 amont) |
| `TIMEOUT` | 504 | OmniRoute n'a pas répondu à temps |
| `UPSTREAM` | 5xx/amont | Autre erreur renvoyée par OmniRoute |

## 4. Persistance

### Choix : Drizzle ORM + better-sqlite3 (plutôt que Prisma)

- **Installation propre ici** : `better-sqlite3` expose des binaires précompilés qui fonctionnent
  directement avec Node 24 sur Windows (`npm install` sans outillage de compilation), et `drizzle-orm`
  est du TypeScript pur. Prisma (v8 encore en release candidate au moment du choix) nécessite un
  moteur binaire supplémentaire et une étape `prisma generate`.
- **Synchrone et simple** : l'API synchrone de better-sqlite3 s'intègre bien aux route handlers (pas de
  pool de connexions à gérer pour une base locale mono-processus).
- **Migrations SQL versionnées** : `drizzle-kit generate` produit des fichiers SQL lisibles dans
  `drizzle/` (`0000_init_conversations.sql` + journal), commités avec le code.
- **Création automatique au premier lancement** : `src/lib/db/index.ts` crée le dossier parent, ouvre
  la base (`DATABASE_PATH`, défaut `./data/chat.db`), active WAL + clés étrangères, puis applique les
  migrations avec `migrate()` (idempotent). Aucune commande manuelle n'est nécessaire.

### Schéma

```
conversations
  id          TEXT PRIMARY KEY            (UUID v4)
  title       TEXT NOT NULL               (repli immédiat, puis titre IA ou renommage)
  created_at  INTEGER NOT NULL            (ms Unix)
  updated_at  INTEGER NOT NULL            (ms Unix ; sert au tri par activité)

messages
  id               INTEGER PRIMARY KEY AUTOINCREMENT  (ordre chronologique garanti)
  conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE
  role             TEXT NOT NULL                       ('user' | 'assistant')
  content          TEXT NOT NULL
  created_at       INTEGER NOT NULL
  INDEX (conversation_id, id)
```

### Cycle de vie du titre

1. Création : `title = deriveFallbackTitle(premierMessage)` (première ligne, ~48 caractères, coupée
   sur un mot, suffixe `…`).
2. En parallèle : `requestAiTitle()` appelle OmniRoute (`model: "auto/fast"`, `stream: false`,
   `max_tokens: 32`, timeout 8 s) avec un prompt français imposant 3–7 mots / 60 caractères.
3. `sanitizeGeneratedTitle()` retire guillemets, markdown, préfixes (« Titre : »), ponctuation finale.
4. `compareAndSetTitle(id, titreRepli, titreIA)` : le titre n'est remplacé que s'il vaut encore le
   repli (un renommage manuel entre-temps n'est jamais écrasé).
5. Le titre effectif est émis au client via `event: title` après `[DONE]` ; en cas d'échec (OmniRoute
   indisponible, 429, réponse vide…), le repli reste affiché.

### Règles de persistance

- Le message utilisateur est enregistré **avant** l'appel amont : si OmniRoute échoue (429, 503, hors
  ligne), la conversation et sa question restent dans l'historique, sans réponse assistant.
- Le message assistant est enregistré à la fin du flux, à l'arrêt par l'utilisateur (texte partiel) ou
  en cas d'erreur en cours de flux (texte partiel) — **uniquement s'il est non vide**.
- Les réponses assistant vides (arrêt avant tout token, réponse vide) ne sont jamais insérées.

## 5. Structure des dossiers

```
omniroute-chat/
├─ PLAN.md                      # ce document
├─ README.md                    # installation, OmniRoute, lancement, dépannage
├─ .env.example                 # variables attendues (copier en .env.local)
├─ .env.local                   # secrets locaux (ignoré par Git)
├─ drizzle.config.ts            # configuration drizzle-kit
├─ drizzle/                     # migrations SQL versionnées + journal
├─ data/chat.db                 # base locale créée automatiquement (ignorée par Git)
├─ next.config.ts               # cacheComponents, serverExternalPackages: better-sqlite3
├─ package.json
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx             # shell HTML, métadonnées, langue fr
│  │  ├─ globals.css            # Tailwind v4 + jetons de thème clair/sombre
│  │  ├─ page.tsx               # page de chat (serveur) → <Chat />
│  │  └─ api/
│  │     ├─ chat/route.ts       # POST : persistance + streaming SSE + titre IA
│  │     ├─ models/route.ts     # GET : liste des modèles OmniRoute (auto, auto/*, …)
│  │     └─ conversations/
│  │        ├─ route.ts         # GET : liste + recherche
│  │        └─ [id]/route.ts    # GET détail, PATCH renommage, DELETE
│  ├─ components/
│  │  ├─ Chat.tsx               # conteneur stateful (historique, envoi, SSE, sidebar)
│  │  ├─ Sidebar.tsx            # présentational : liste, recherche, renommage, suppression
│  │  ├─ MessageList.tsx        # présentational : accueil, chargement, messages
│  │  ├─ Markdown.tsx           # rendu Markdown sans état : GFM, KaTeX, coloration, Copier
│  │  ├─ SettingsPanel.tsx      # présentational : modèle, prompt système, température, thème
│  │  └─ icons.tsx              # icônes SVG inline
│  └─ lib/
│     ├─ api-client.ts          # fetch typé côté navigateur (conversationsApi, modelsApi)
│     ├─ api-error.ts           # ApiError, errorResponse, readJsonBody (serveur)
│     ├─ settings.ts            # réglages : types, presets, store localStorage, thème
│     ├─ use-chat-settings.ts   # hook de réglages (useSyncExternalStore)
│     ├─ markdown-blocks.ts     # découpage AST en blocs mémoïsables (streaming)
│     ├─ http.ts                # même-origine, en-têtes no-store (serveur)
│     ├─ validation.ts          # validateurs (titre, identifiant) (serveur)
│     ├─ omniroute.ts           # config secrète, appel amont streamé, mapping d'erreurs (serveur)
│     ├─ title.ts               # repli, nettoyage, génération IA du titre (serveur)
│     ├─ sse.ts                 # parseur SSE (événements typés) + extraction des deltas
│     ├─ types.ts               # types partagés (API + UI)
│     └─ db/
│        ├─ index.ts            # ouverture SQLite, pragmas, migrations auto (serveur)
│        ├─ schema.ts           # tables Drizzle
│        └─ conversations.ts    # toutes les requêtes conversations/messages
└─ public/
```

## 6. Client : propriété de l'état

- **Conversations** : `useState` dans `Chat.tsx`, toujours remplies par `GET /api/conversations`
  (anti-rebond 220 ms sur la recherche, annulation des requêtes obsolètes). Mises à jour optimistes
  uniquement avec la réponse du serveur (renommage → `{ conversation }`, suppression → retrait local
  puis resynchronisation, événement `title` → titre exact venu du serveur).
- **Conversation active** : `activeId` + `activeIdRef` (valeur synchrone pour les callbacks) ; reflétée
  dans l'URL via `?c=<id>` (`history.replaceState`) et restaurée au montage. Un chargement obsolète
  est ignoré grâce à un numéro de séquence.
- **Messages affichés** : remplacés par la réponse de `GET /api/conversations/[id]` à l'ouverture ;
  pendant l'envoi, seuls le message optimiste et le placeholder assistant sont ajoutés localement.
  Le serveur enregistre la réponse au fil de l'eau : un rechargement ou un changement de conversation
  ne perd rien.
- **Rendu Markdown** : `Markdown.tsx` est sans état métier et mémoïsé ; `MessageList.tsx` lui passe
  le contenu (différé par `useDeferredValue` pendant le streaming). Le document est découpé en blocs
  de premier niveau par AST (`markdown-blocks.ts`), chaque bloc étant mémoïsé : pendant le flux,
  seuls le dernier bloc et les données qui changent sont re-rendus. Aucun HTML brut n'est injecté
  (react-markdown échappe le HTML), les URL passent par `defaultUrlTransform` (pas de `javascript:`).
- **Génération en cours** : `abortRef`, `streamingRef` (verrou synchrone), `isStreaming`. À `[DONE]`,
  la saisie est libérée immédiatement ; le flux reste ouvert en arrière-plan le temps de l'événement
  `title`. Changer de conversation ou en créer une nouvelle annule la génération en cours (le serveur
  conserve le texte partiel).
- **Barre latérale** : tiroir sur mobile (`sidebarOpen`, voile, Échap, focus sur la recherche à
  l'ouverture), repli sur bureau persisté dans `localStorage` via `useSyncExternalStore`.
- **Réglages** : `useChatSettings` lit/écrit `localStorage` via `useSyncExternalStore`
  (`omniroute-chat:settings`) : modèle, prompt système (presets), température, max tokens, thème.
  `SettingsPanel.tsx` est présentational (dialogue modal, Échap, piège à tabulation, focus rendu au
  bouton d'ouverture). La liste des modèles est chargée à la première ouverture via `GET /api/models`
  (bouton « Réessayer » en cas d'échec) et mise en cache pour la session.
- **Thème** : le script inline de `layout.tsx` applique `data-theme="light" | "dark"` sur `<html>`
  avant le premier rendu (pas de flash) ; le hook applique les changements et suit l'OS en mode
  « Système ».
- **Raccourcis clavier** : `Ctrl/Cmd+,` ouvre les réglages, `Ctrl/Cmd+K` ouvre la barre latérale si
  besoin et place le focus sur la recherche ; `Échap` ferme les dialogues et tiroirs.

## 7. Feuille de route

- **Passe 1 — MVP ✅** : squelette Next.js + Tailwind, proxy `POST /api/chat` SSE, chat en streaming,
  bouton « Arrêter la génération », erreurs de base.
- **Passe 2 — Persistance & historique ✅** : SQLite (Drizzle + better-sqlite3) avec migrations
  versionnées et création automatique, barre latérale rétractable (création, renommage, suppression,
  recherche titre + contenu), titre généré par l'IA avec repli, conservation des réponses partielles,
  restauration de la conversation active au rechargement.
- **Passe 3 — Rendu riche ✅** : Markdown GFM + coloration highlight.js + bouton « Copier » par
  bloc, tableaux, listes, citations, liens sûrs, LaTeX en ligne et en bloc via KaTeX, blocs
  mémoïsés pour un streaming fluide.
- **Passe 4 — Modèles & personnalisation ✅** : `GET /api/models` + sélecteur (`auto`, `auto/*`),
  prompt système + presets, température / max tokens transmis à OmniRoute, thème clair/sombre/système
  sans flash, raccourcis clavier (réglages, recherche).
- **Passe 5 — Actions, fichiers & sécurité** : régénérer / modifier / copier, bouton « Réessayer »,
  upload texte/code et images (vision), export Markdown / JSON, rate limiting des routes API.
- **Passe 6 — Industrialisation** : Dockerfile, `docker-compose.yml` (site + OmniRoute + volume pour
  la base), README complet, tests automatisés, commits atomiques.

## 8. Choix techniques

- **Next.js 16 (App Router)** : route handlers Web standard ; `cacheComponents` impose de ne pas
  exporter `runtime`/`dynamic` dans les routes ; `unstable_rethrow` laisse Next gérer ses erreurs
  internes de prérendu.
- **better-sqlite3 externalisé** (`serverExternalPackages`) : module natif chargé par Node à l'exécution.
- **Tailwind CSS v4** : jetons de thème via variables CSS (`@theme inline`), prêt pour un sélecteur
  clair/sombre.
- **Parseur SSE maison** (~100 lignes) : événements typés (`message` / `title`), partagé entre le
  serveur (accumulation) et le client (affichage), sans SDK.
- **Polices système** : aucun téléchargement externe au build.
- **Réglages locaux** : préférences dans `localStorage` via une petite source externe
  `useSyncExternalStore` (pas de setState dans les effets, synchronisation entre onglets par
  l'événement `storage`), validées de nouveau côté serveur à chaque `POST /api/chat`.
- **Rendu Markdown** : `react-markdown` (React pur, sans `dangerouslySetInnerHTML`), `remark-gfm`,
  `remark-math` + `rehype-katex` (CSS KaTeX importé localement), `rehype-highlight` avec seulement
  ~27 langages enregistrés à la demande et `detect: false` pour éviter l'auto-détection coûteuse.
  La coloration utilise nos variables CSS (`--hl-*`) afin de rester lisible en clair et en sombre.
