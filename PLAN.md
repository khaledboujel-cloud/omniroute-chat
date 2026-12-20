# Architecture Plan — OmniRoute Chat

A French-language AI chat application built with **Next.js (App Router) + TypeScript + Tailwind CSS**.
OmniRoute is the single inference backend (OpenAI-compatible API); the browser **never** talks to
OmniRoute directly and **never** sees the API key.

> **Current status — pass 4 complete**: SSE streaming chat, history persisted in SQLite (collapsible
> sidebar: create, rename, delete, search, AI-generated title), full Markdown rendering (GFM,
> syntax highlighting, **Copy** button, KaTeX), OmniRoute model selector, chat settings (system
> prompt + presets, temperature, max tokens), light/dark/system theme, keyboard shortcuts, secure
> proxy. See the roadmap in §7.

## 1. Principles

1. **The key stays server-side.** `OMNIROUTE_BASE_URL` and `OMNIROUTE_API_KEY` live in `.env.local`
   (not versioned) and are only read by server code (`src/lib/omniroute.ts`). No `NEXT_PUBLIC_*`
   variables, no secrets in the client bundle or logs.
2. **A single source of truth: the server.** Conversations and messages live in SQLite; all
   reads/writes go through `src/lib/db/conversations.ts` and the API routes. The client keeps no
   parallel history (no `localStorage`, no IndexedDB): it reloads from the API when switching
   conversations and on page reload (`?c=<id>` in the URL).
3. **Client-side state ownership.**
   - `Chat.tsx` is the only stateful container: list + search, active conversation, displayed
     messages, ongoing generation, sidebar state, settings dialog state.
   - `Sidebar.tsx`, `MessageList.tsx`, `Markdown.tsx` and `SettingsPanel.tsx` are presentational:
     props in, callbacks out; only strictly local UI state (title being edited, delete confirmation,
     focus trap) stays with them.
   - `src/lib/api-client.ts` centralizes HTTP calls and normalized error parsing.
4. **End-to-end streaming, persisted along the way.** The server relays OmniRoute's SSE stream
   while accumulating `choices[0].delta.content`. At the end of the stream (**or when the user
   stops it**), the accumulated text is stored. An empty assistant message is never persisted.
5. **The AI title is never blocking.** When the conversation is created, a fallback title derived
   from the first message is stored immediately. AI generation starts in parallel with streaming;
   its result replaces the title (compare-and-set) and is pushed to the client via an SSE `title`
   event emitted **after** `[DONE]`. On failure, the fallback title stays in the database.
6. **Normalized errors.** Every route returns `{ "error": { "code", "message", "detail"? } }` with an
   explicit HTTP status, never an HTML page or internal details.
7. **Strict input validation.** Every route re-validates its body and parameters; nothing from the
   client body is copied blindly to OmniRoute or the database.

## 2. Message flow

```
Browser (Chat.tsx)
  │  POST /api/chat  { conversationId: null | "<uuid>", content: "...", model?, systemPrompt?,
  │                     temperature?, maxTokens? }
  ▼
Server route (src/app/api/chat/route.ts)
  │  1. same-origin check + validation
  │  2. OmniRoute configuration read from process.env
  │  3. conversation created if needed (fallback title) + user message stored
  │  4. AI title generation started IN PARALLEL (promise independent from the client)
  │  5. full history reloaded from the database → POST {OMNIROUTE_BASE_URL}/chat/completions (stream: true)
  ▼
OmniRoute (localhost:20128/v1) ──► free provider (automatic routing + fallback)
  │  OpenAI SSE: data: {"choices":[{"delta":{"content":"..."}}]} … data: [DONE]
  ▼
Next.js route
  │  • relays every SSE byte to the client
  │  • accumulates text; at the end / on cancellation: INSERT assistant message (if non-empty)
  │  • after [DONE]: waits for the title (capped at 8 s), emits `event: title` and closes the stream
  ▼
Browser: SseParser → deltas displayed token by token; [DONE] frees the input;
         the `title` event updates the sidebar and header.
```

`X-Conversation-Id` header: present on all `/api/chat` responses as soon as the conversation exists
(success **and** 429/502/503 errors…), so the client can adopt the ID of a freshly created
conversation even if OmniRoute fails afterwards.

## 3. API

### `POST /api/chat` — send a message (SSE response)

| Part | Detail |
| --- | --- |
| Request | `{ conversationId?: string \| null, content: string, model?: string (default "auto"), systemPrompt?: string (≤ 8000 chars), temperature?: number (0–2), maxTokens?: integer (1–32768) }` |
| Success | `200`, `X-Conversation-Id`, `Content-Type: text/event-stream`; OpenAI chunks relayed, `data: [DONE]`, then optional `event: title` / `data: {"title":"..."}` |
| Error | 4xx/5xx status + normalized JSON (and `X-Conversation-Id` if the conversation was created) |

Any system prompt is prefixed to the history for that upstream call only: it is not persisted in
the conversation messages. `temperature` and `maxTokens` are forwarded to OmniRoute (`max_tokens`)
when provided.

### `GET /api/models` — available models

Relays `GET {OMNIROUTE_BASE_URL}/models` (key added server-side) and normalizes it to
`{ models: [{ id, ownedBy? }], defaultModel: "auto" }`. `auto` is always first, followed by `auto/*`
variants, then other models filtered on a safe identifier and de-duplicated. `no-store` response;
normalized errors (`CONFIG`, `AUTH`, `UNREACHABLE`, `TIMEOUT`, `UPSTREAM`…).

### `GET /api/conversations?q=…` — history

Returns `{ conversations: [{ id, title, createdAt, updatedAt }] }`, sorted by descending activity.
`q` filters (ASCII case-insensitive) on the **title** or **message content**; SQL wildcards `%` and
`_` are escaped.

### `/api/conversations/[id]`

| Method | Effect |
| --- | --- |
| `GET` | `{ conversation, messages: [{ id, role, content, createdAt }] }` (chronological order) |
| `PATCH` | `{ title }` → normalizes (collapses whitespace, 1–80 characters), returns `{ conversation }`; does not change `updatedAt` |
| `DELETE` | Deletes the conversation and its messages (cascade) → `204` |

All mutations (`POST /api/chat`, `PATCH`, `DELETE`) reject foreign origins (403).

### Error codes

| Code | Status | Case |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | Invalid JSON, empty content, empty title or title > 80 chars, invalid ID/model/temperature/maxTokens/systemPrompt |
| `AUTH` | 401 | OmniRoute key rejected (upstream 401/403) |
| `FORBIDDEN_ORIGIN` | 403 | Browser request from another origin |
| `NOT_FOUND` | 404 | Conversation does not exist or was deleted |
| `RATE_LIMIT` | 429 | Provider quota exhausted (upstream 429) |
| `CONFIG` | 500 | `OMNIROUTE_API_KEY` missing server-side |
| `INTERNAL` | 500 | Unexpected error (never detailed to the client) |
| `UNREACHABLE` | 502 | OmniRoute unreachable (not started, wrong URL…) |
| `NO_PROVIDER` | 503 | No eligible provider (upstream 503) |
| `TIMEOUT` | 504 | OmniRoute did not answer in time |
| `UPSTREAM` | 5xx/upstream | Other error returned by OmniRoute |

## 4. Persistence

### Choice: Drizzle ORM + better-sqlite3 (over Prisma)

- **Clean install here**: `better-sqlite3` ships prebuilt binaries that work directly with Node 24
  on Windows (`npm install` without a compiler toolchain), and `drizzle-orm` is pure TypeScript.
  Prisma (v8 still in release candidate at the time of the choice) requires an extra binary engine
  and a `prisma generate` step.
- **Synchronous and simple**: better-sqlite3's synchronous API fits route handlers well (no
  connection pool to manage for a single-process local database).
- **Versioned SQL migrations**: `drizzle-kit generate` produces readable SQL files in `drizzle/`
  (`0000_init_conversations.sql` + journal), committed with the code.
- **Automatic creation on first launch**: `src/lib/db/index.ts` creates the parent directory, opens
  the database (`DATABASE_PATH`, default `./data/chat.db`), enables WAL + foreign keys, then applies
  migrations with `migrate()` (idempotent). No manual command is needed.

### Schema

```
conversations
  id          TEXT PRIMARY KEY            (UUID v4)
  title       TEXT NOT NULL               (immediate fallback, then AI title or rename)
  created_at  INTEGER NOT NULL            (Unix ms)
  updated_at  INTEGER NOT NULL            (Unix ms; used for activity sorting)

messages
  id               INTEGER PRIMARY KEY AUTOINCREMENT  (guaranteed chronological order)
  conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE
  role             TEXT NOT NULL                       ('user' | 'assistant')
  content          TEXT NOT NULL
  created_at       INTEGER NOT NULL
  INDEX (conversation_id, id)
```

### Title lifecycle

1. Creation: `title = deriveFallbackTitle(firstMessage)` (first line, ~48 characters, cut at a word
   boundary, `…` suffix).
2. In parallel: `requestAiTitle()` calls OmniRoute (`model: "auto/fast"`, `stream: false`,
   `max_tokens: 32`, 8 s timeout) with a French prompt enforcing 3–7 words / 60 characters.
3. `sanitizeGeneratedTitle()` strips quotes, markdown, prefixes ("Titre :"), trailing punctuation.
4. `compareAndSetTitle(id, fallbackTitle, aiTitle)`: the title is only replaced if it still equals
   the fallback (a manual rename in the meantime is never overwritten).
5. The effective title is emitted to the client via `event: title` after `[DONE]`; on failure
   (OmniRoute unavailable, 429, empty response…), the fallback stays displayed.

### Persistence rules

- The user message is stored **before** the upstream call: if OmniRoute fails (429, 503, offline),
  the conversation and its question remain in history without an assistant response.
- The assistant message is stored at the end of the stream, when the user stops generation (partial
  text) or when an error occurs mid-stream (partial text) — **only if non-empty**.
- Empty assistant responses (stopped before any token, empty response) are never inserted.

## 5. Folder structure

```
omniroute-chat/
├─ PLAN.md                      # this document
├─ README.md                    # setup, OmniRoute, running, troubleshooting
├─ .env.example                 # expected variables (copy to .env.local)
├─ .env.local                   # local secrets (ignored by Git)
├─ drizzle.config.ts            # drizzle-kit configuration
├─ drizzle/                     # versioned SQL migrations + journal
├─ data/chat.db                 # local database created automatically (ignored by Git)
├─ next.config.ts               # cacheComponents, serverExternalPackages: better-sqlite3
├─ package.json
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx             # HTML shell, metadata, lang="fr", no-flash theme script
│  │  ├─ globals.css            # Tailwind v4 + light/dark theme tokens
│  │  ├─ page.tsx               # chat page (server) → <Chat />
│  │  └─ api/
│  │     ├─ chat/route.ts       # POST: persistence + SSE streaming + AI title + settings validation
│  │     ├─ models/route.ts     # GET: OmniRoute model list (auto, auto/*, …)
│  │     └─ conversations/
│  │        ├─ route.ts         # GET: list + search
│  │        └─ [id]/route.ts    # GET detail, PATCH rename, DELETE
│  ├─ components/
│  │  ├─ Chat.tsx               # stateful container (history, sending, SSE, sidebar, settings)
│  │  ├─ Sidebar.tsx            # presentational: list, search, rename, delete
│  │  ├─ MessageList.tsx        # presentational: welcome, loading, messages
│  │  ├─ Markdown.tsx           # stateless Markdown rendering: GFM, KaTeX, highlighting, Copy
│  │  ├─ SettingsPanel.tsx      # presentational: model, system prompt, temperature, theme
│  │  └─ icons.tsx              # inline SVG icons
│  └─ lib/
│     ├─ api-client.ts          # typed browser fetch (conversationsApi, modelsApi)
│     ├─ api-error.ts           # ApiError, errorResponse, readJsonBody (server)
│     ├─ settings.ts            # settings: types, presets, localStorage store, theme
│     ├─ use-chat-settings.ts   # settings hook (useSyncExternalStore)
│     ├─ markdown-blocks.ts     # AST split into memoizable blocks (streaming)
│     ├─ http.ts                # same-origin check, no-store headers (server)
│     ├─ validation.ts          # validators (title, conversation ID, model ID) (server)
│     ├─ omniroute.ts           # secret config, streamed upstream call, error mapping (server)
│     ├─ title.ts               # fallback, cleanup, AI title generation (server)
│     ├─ sse.ts                 # SSE parser (typed events) + delta extraction
│     ├─ types.ts               # shared types (API + UI)
│     └─ db/
│        ├─ index.ts            # SQLite open, pragmas, automatic migrations (server)
│        ├─ schema.ts           # Drizzle tables
│        └─ conversations.ts    # all conversation/message queries
└─ public/
```

## 6. Client: state ownership

- **Conversations**: `useState` in `Chat.tsx`, always populated from `GET /api/conversations`
  (220 ms debounce on search, obsolete requests cancelled). Optimistic updates only with the server
  response (rename → `{ conversation }`, delete → local removal then resync, `title` event → exact
  title from the server).
- **Active conversation**: `activeId` + `activeIdRef` (synchronous value for callbacks); mirrored in
  the URL via `?c=<id>` (`history.replaceState`) and restored on mount. A stale load is ignored via a
  sequence number.
- **Displayed messages**: replaced by the `GET /api/conversations/[id]` response when opened; while
  sending, only the optimistic user message and assistant placeholder are added locally. The server
  stores the response along the way: reloading or switching conversations loses nothing.
- **Markdown rendering**: `Markdown.tsx` has no business state and is memoized; `MessageList.tsx`
  passes it the content (deferred with `useDeferredValue` while streaming). The document is split
  into top-level blocks through the AST (`markdown-blocks.ts`), each block being memoized: during
  streaming, only the last block and changing data are re-rendered. No raw HTML is injected
  (react-markdown escapes HTML), URLs go through `defaultUrlTransform` (no `javascript:`).
- **Ongoing generation**: `abortRef`, `streamingRef` (synchronous lock), `isStreaming`. On `[DONE]`
  the input is released immediately; the stream stays open in the background while waiting for the
  `title` event. Switching or creating a conversation aborts the current generation (the server
  keeps the partial text).
- **Sidebar**: drawer on mobile (`sidebarOpen`, backdrop, Escape, focus on search when opened),
  collapsed state on desktop persisted in `localStorage` via `useSyncExternalStore`.
- **Settings**: `useChatSettings` reads/writes `localStorage` via `useSyncExternalStore`
  (`omniroute-chat:settings`): model, system prompt (presets), temperature, max tokens, theme.
  `SettingsPanel.tsx` is presentational (modal dialog, Escape, focus trap, focus returned to the
  trigger button). The model list is loaded on first open via `GET /api/models` (**Retry** button on
  failure) and cached for the session.
- **Theme**: the inline script in `layout.tsx` applies `data-theme="light" | "dark"` on `<html>`
  before first paint (no flash); the hook applies changes and follows the OS in **System** mode.
- **Keyboard shortcuts**: `Ctrl/Cmd+,` opens settings, `Ctrl/Cmd+K` opens the sidebar if needed and
  focuses search; `Escape` closes dialogs and drawers.

## 7. Roadmap

- **Pass 1 — MVP ✅**: Next.js + Tailwind skeleton, SSE `POST /api/chat` proxy, streaming chat,
  **Stop generation** button, basic errors.
- **Pass 2 — Persistence & history ✅**: SQLite (Drizzle + better-sqlite3) with versioned migrations
  and automatic creation, collapsible sidebar (create, rename, delete, title + content search),
  AI-generated title with fallback, partial response preservation, active conversation restored on
  reload.
- **Pass 3 — Rich rendering ✅**: GFM Markdown + highlight.js syntax highlighting + per-block
  **Copy** button, tables, lists, blockquotes, safe links, inline and block LaTeX via KaTeX,
  memoized blocks for smooth streaming.
- **Pass 4 — Models & personalization ✅**: `GET /api/models` + selector (`auto`, `auto/*`), system
  prompt + presets, temperature / max tokens forwarded to OmniRoute, no-flash light/dark/system
  theme, keyboard shortcuts (settings, search).
- **Pass 5 — Actions, files & security**: regenerate / edit / copy, **Retry** button, text/code and
  image (vision) uploads, Markdown / JSON export, API route rate limiting.
- **Pass 6 — Production hardening**: Dockerfile, `docker-compose.yml` (site + OmniRoute + volume for
  the database), complete README, automated tests, atomic commits.

## 8. Technical choices

- **Next.js 16 (App Router)**: standard Web route handlers; `cacheComponents` forbids exporting
  `runtime`/`dynamic` from routes; `unstable_rethrow` lets Next handle its internal prerender
  errors.
- **better-sqlite3 externalized** (`serverExternalPackages`): native module loaded by Node at
  runtime.
- **Tailwind CSS v4**: theme tokens through CSS variables (`@theme inline`), ready for the
  light/dark selector via `data-theme`.
- **Custom SSE parser** (~100 lines): typed events (`message` / `title`), shared between server
  (accumulation) and client (display), no SDK.
- **System fonts**: no external downloads at build time.
- **Local settings**: `localStorage` preferences through a small external store read with
  `useSyncExternalStore` (no setState inside effects, cross-tab sync via the `storage` event),
  validated again server-side on every `POST /api/chat`.
- **Markdown rendering**: `react-markdown` (pure React, no `dangerouslySetInnerHTML`), `remark-gfm`,
  `remark-math` + `rehype-katex` (KaTeX CSS imported locally), `rehype-highlight` with only ~27
  languages registered on demand and `detect: false` to avoid expensive auto-detection. Syntax
  colors use our CSS variables (`--hl-*`) so they remain readable in light and dark themes.
