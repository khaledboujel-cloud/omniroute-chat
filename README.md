# OmniRoute Chat

A French-language, streaming AI chat app powered by [OmniRoute](https://github.com/cheaper-inference/OmniRoute):
an open-source (MIT) gateway that aggregates the free tiers of dozens of AI providers behind a single
OpenAI-compatible endpoint, with smart routing and automatic failover when a quota runs out.

> **Project status — pass 4** : SSE streaming chat with a **Stop generation** button, conversation
> history persisted in SQLite (collapsible sidebar: create, rename, delete, search, AI-generated
> titles), full Markdown rendering with syntax highlighting, **Copy** buttons and LaTeX formulas,
> an OmniRoute model selector, chat settings (system prompt and presets, temperature, max response
> length) and a light/dark/system theme picker, plus a secure server-side proxy. Message actions,
> uploads, export, rate limiting and Docker are planned for the next passes (see [PLAN.md](PLAN.md)).

> The app interface is currently in French; this documentation is in English.

## Features

- 💬 **Streaming chat**: tokens appear in real time, with a **Stop generation** button. Text already
  received is kept even if you stop mid-response.
- 🗂️ **Conversation history** (SQLite):
  - collapsible sidebar on desktop, drawer on mobile;
  - **New conversation** (created when the first message is sent);
  - inline **rename** (1–80 characters) and **delete** with confirmation;
  - instant **search** across titles and message contents;
  - **AI-generated title** from the first message, with an immediate fallback (title derived from
    the message) if OmniRoute is unavailable or too slow — title generation never blocks the
    response;
  - the open conversation is kept in the URL (`?c=<id>`) and restored on reload.
- 📝 **Full Markdown rendering** for assistant messages: headings, lists, tables, blockquotes, safe
  links, syntax-highlighted code blocks (language label + **Copy** button with accessible
  confirmation), and inline (`$…$`) and block (`$$…$$`) LaTeX math via KaTeX — readable in both light
  and dark themes, including on mobile. Streaming stays smooth: incomplete Markdown (unclosed code
  block or formula) does not break the rendering, and completed blocks are not re-rendered.
- 🔐 **OmniRoute API key stays server-side**: the browser only calls our own API routes.
- 🧭 **Model selector**: actual list of models exposed by OmniRoute (`auto` first, `auto/*` variants,
  provider models), loaded when settings are opened, with an error message and **Retry** button if
  OmniRoute is unavailable. `auto` remains the default.
- 🎛️ **Chat settings** (header model button or `Ctrl/Cmd+,`): free-form system prompt with presets
  (direct answer, teaching, senior developer, writer, translator), temperature (0 to 2), optional
  max response length (1 to 32,768 tokens), light / dark / system theme. Settings are stored in the
  browser and validated server-side on every send; the system prompt does not leak into the
  conversation history.
- 🌓 **Light, dark or system theme** applied before the first paint (no flash), including code blocks
  and LaTeX formulas.
- ⌨️ **Keyboard shortcuts**: `Ctrl/Cmd+,` opens settings, `Ctrl/Cmd+K` focuses the history search,
  `Escape` closes settings and the mobile drawer.
- ⚠️ Clear error messages: OmniRoute unreachable, quota exhausted (429), no eligible provider (503)…
- ⌨️ `Enter` sends, `Shift+Enter` adds a new line; auto-growing input and smart auto-scroll.
- 📱 Responsive interface, keyboard and screen-reader accessible.

## Prerequisites

- Node.js 20.9 or newer (tested with Node 24) and npm.
- OmniRoute installed and running (locally or on a server).

## 1. Install and start OmniRoute

```bash
npm install -g omniroute
omniroute
```

OmniRoute starts at [http://localhost:20128](http://localhost:20128) (dashboard) and exposes its
OpenAI-compatible API at `http://localhost:20128/v1`.

## 2. Connect a free provider and create a key

1. Open the dashboard: [http://localhost:20128](http://localhost:20128).
2. Go to **Providers** and connect a provider whose free tier suits you (provider API key or account
   sign-in). OmniRoute will automatically fail over between providers when a quota is reached.
3. Go to **API Keys** (or **Endpoints**) and create an OmniRoute API key. Copy it: it will not be
   shown in full again.

Quick command-line check (replace `YOUR_KEY`):

```bash
curl http://localhost:20128/v1/models -H "Authorization: Bearer YOUR_KEY"
```

## 3. Configure the site

```bash
cp .env.example .env.local
```

Then edit `.env.local`:

| Variable | Purpose | Example |
| --- | --- | --- |
| `OMNIROUTE_BASE_URL` | Base URL of the OmniRoute API, ending with `/v1` | `http://localhost:20128/v1` |
| `OMNIROUTE_API_KEY` | API key created in the OmniRoute dashboard | `your_secret_key` |
| `DATABASE_PATH` *(optional)* | SQLite file for conversation history | `./data/chat.db` (default) |

> ⚠️ OmniRoute variables must **never** be prefixed with `NEXT_PUBLIC_`: they are only read on the
> server, which adds the `Authorization` header and relays the SSE stream. `.env.local` is ignored
> by Git.

## 4. Run the site

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

For a production build:

```bash
npm run build
npm start
```

Other commands: `npm run lint` (ESLint), `npm run typecheck` (TypeScript).

## 5. History and database

- **No manual step required**: on first launch the app creates `data/chat.db` (the `data/` directory
  is ignored by Git), enables WAL mode and applies the versioned SQL migrations from `drizzle/`.
- **Migrations** are generated with Drizzle Kit and committed to `drizzle/`.
  ```bash
  npm run db:generate   # after changing src/lib/db/schema.ts → new SQL file in drizzle/
  npm run db:migrate    # (optional) applies migrations to the local database without starting the site
  ```
- **Starting over**: stop the site, then delete `data/chat.db` (and `data/chat.db-wal`,
  `data/chat.db-shm`). The database is recreated on the next start.
- **Titles**: the fallback title is stored immediately, then replaced by the AI title (`auto/fast`
  model, 8 s timeout) unless you renamed the conversation in the meantime. Generation failures are
  logged server-side (`[title] … repli sur le titre dérivé`) and never interrupt the chat.
- **Stopping mid-generation**: text already received is saved as an assistant message. Empty
  responses are never stored.

## Troubleshooting

| Message shown (French UI) | Likely cause | Fix |
| --- | --- | --- |
| « Impossible de joindre OmniRoute… » | OmniRoute is not running or the URL is wrong | Start `omniroute`, check `OMNIROUTE_BASE_URL` (must end with `/v1`). |
| « Clé API OmniRoute refusée… » | Missing, wrong or revoked key | Copy the key from **API Keys** into `.env.local`, then restart the site. |
| « Quota épuisé chez les fournisseurs (429)… » | All connected free tiers reached their quota | Try again later or connect another provider in OmniRoute. |
| « Aucun fournisseur éligible… (503) » | No provider connected / all failing | Check connected providers in the OmniRoute dashboard. |
| « Le serveur n'est pas configuré… » | `OMNIROUTE_API_KEY` is missing | Fill in `.env.local` and restart the server. |
| The title stays the one derived from the first message | AI title generation failed or was too slow | Check server logs (`[title] …`); chat still works. |
| Startup error related to `better-sqlite3` | Native module not loaded | Delete `node_modules` and run `npm install` again (prebuilt binaries are provided for Node 20/22/24). |

## Architecture (overview)

- `src/app/api/chat/route.ts` — send a message: create a conversation if needed, persist the user
  message, generate the AI title in parallel, relay SSE while accumulating and storing the response,
  emit the `title` event after `[DONE]`.
- `src/app/api/models/route.ts` — OmniRoute model list relayed and normalized (`auto` first).
- `src/app/api/conversations/…` — list + search (`GET /api/conversations?q=`), details, rename
  (`PATCH`) and delete (`DELETE`).
- `src/components/SettingsPanel.tsx` + `src/lib/settings.ts` / `use-chat-settings.ts` — chat settings
  (model, system prompt, temperature, max tokens, theme) stored in the browser; `Chat.tsx` remains
  the single owner of business state.
- `src/lib/db/` — Drizzle schema, SQLite opening + automatic migrations, and all queries (the only
  layer touching the database).
- `src/lib/title.ts` — fallback title, AI title cleanup, generation via OmniRoute.
- `src/lib/omniroute.ts` — secret configuration, upstream calls and error mapping (401/403, 429, 503,
  network…).
- `src/lib/sse.ts` — incremental SSE parser (`message` / `title` events) and delta extraction.
- `src/components/Chat.tsx` — the only stateful container; `Sidebar.tsx`, `MessageList.tsx` and
  `SettingsPanel.tsx` are presentational.
- `PLAN.md` — detailed architecture, database schema, API contract and roadmap.

## Deployment

Coming in the final pass: `Dockerfile` and `docker-compose.yml` to host the site **and** OmniRoute
together (with a volume for `data/chat.db`), since OmniRoute must be reachable by the Next.js server
for the site to work online.
