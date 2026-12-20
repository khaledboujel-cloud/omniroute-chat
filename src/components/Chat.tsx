"use client";

/**
 * Chat — composant client principal.
 *
 * Il ne connaît ni OmniRoute ni la clé API : il appelle uniquement notre route
 * serveur POST /api/chat, lit le flux SSE et affiche les tokens au fil de l'eau.
 * Le bouton « Arrêter la génération » annule la requête fetch, ce qui coupe
 * aussi l'appel amont côté serveur.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { parseStreamChunk, SseParser } from "@/lib/sse";
import { DEFAULT_MODEL, type ApiErrorBody } from "@/lib/types";
import { AlertIcon, RouteIcon, SendIcon, StopIcon } from "./icons";

type MessageStatus = "streaming" | "done" | "stopped" | "error";

interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  /** Message d'erreur lisible (uniquement si status === "error"). */
  error?: string;
}

const FALLBACK_ERROR = "Une erreur inattendue est survenue. Réessayez.";

/** Suggestions affichées sur l'écran d'accueil (envoyées au clic). */
const SUGGESTIONS = [
  "Explique-moi les bases de TypeScript avec un exemple concret.",
  "Écris une fonction Python qui trie une liste par ordre alphabétique.",
  "Résume la théorie de la relativité simplement, pour un débutant.",
  "Propose-moi 5 idées de projet web réalisables en un week-end.",
];

/** Identifiant unique côté client (pas de dépendance externe). */
function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Extrait le message d'erreur d'une réponse JSON de notre API. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as Partial<ApiErrorBody>;
    const message = data?.error?.message;
    if (typeof message === "string" && message.trim()) return message;
  } catch {
    // Réponse non JSON (ex. erreur proxy) : message générique.
  }
  return FALLBACK_ERROR;
}

export function Chat() {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  /** Verrou synchrone : empêche deux envois simultanés avant le re-rendu. */
  const streamingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  /** Vrai tant que l'utilisateur est proche du bas : permet l'auto-scroll intelligent. */
  const stickToBottomRef = useRef(true);

  /** Annule la génération en cours (bouton « Arrêter la génération »). */
  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /** Envoie un nouveau message utilisateur et lance la génération. */
  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || streamingRef.current) return;

      const userMessage: UiMessage = {
        id: createId(),
        role: "user",
        content: text,
        status: "done",
      };
      const history = [...messages, userMessage];
      const assistantId = createId();

      setInput("");
      streamingRef.current = true;
      setIsStreaming(true);
      stickToBottomRef.current = true;
      setMessages([
        ...history,
        { id: assistantId, role: "assistant", content: "", status: "streaming" },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;
      // Objet mutable : TS ne suit pas les mutations faites dans une closure.
      const streamState: { error: string | null } = { error: null };

      const applyEvents = (events: string[]) => {
        for (const data of events) {
          if (data === "[DONE]") continue;
          const { text: delta, error } = parseStreamChunk(data);
          if (error) {
            streamState.error = error;
            continue;
          }
          if (!delta) continue;
          setMessages((previous) =>
            previous.map((message) =>
              message.id === assistantId
                ? { ...message, content: message.content + delta }
                : message,
            ),
          );
        }
      };

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: DEFAULT_MODEL,
            // On n'envoie pas les réponses assistant vides (erreur ou arrêt
            // avant tout texte) : OmniRoute attend un contenu non vide.
            messages: history
              .filter(
                (message) => message.role === "user" || message.content.trim().length > 0,
              )
              .map(({ role, content }) => ({ role, content })),
          }),
          signal: controller.signal,
        });

        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok || !contentType.includes("text/event-stream") || !response.body) {
          throw new Error(await readErrorMessage(response));
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();

        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            applyEvents(parser.push(decoder.decode(value, { stream: true })));
          }
          // Fin de flux : on traite les caractères et l'événement éventuellement en attente.
          applyEvents(parser.push(decoder.decode()));
          applyEvents(parser.flush());
        } finally {
          reader.releaseLock();
        }

        if (streamState.error) {
          throw new Error(streamState.error);
        }

        setMessages((previous) =>
          previous.map((message) =>
            message.id === assistantId ? { ...message, status: "done" } : message,
          ),
        );
      } catch (error) {
        if (controller.signal.aborted) {
          // Arrêt demandé par l'utilisateur : on conserve le texte déjà reçu.
          setMessages((previous) =>
            previous.map((message) =>
              message.id === assistantId ? { ...message, status: "stopped" } : message,
            ),
          );
        } else {
          const message =
            error instanceof Error && error.message.trim()
              ? error.message
              : FALLBACK_ERROR;
          setMessages((previous) =>
            previous.map((item) =>
              item.id === assistantId
                ? { ...item, status: "error", error: message }
                : item,
            ),
          );
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        streamingRef.current = false;
        setIsStreaming(false);
        textareaRef.current?.focus();
      }
    },
    [messages],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendMessage(input);
  };

  /** Entrée = envoyer, Maj+Entrée = retour à la ligne (hors composition IME). */
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage(input);
    }
  };

  /** Zone de saisie auto-extensible (hauteur maximale ~200 px). */
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [input]);

  /** Auto-scroll : ne suit le bas que si l'utilisateur y est déjà (ou vient d'envoyer). */
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    if (stickToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages]);

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
  };

  const lastMessage = messages[messages.length - 1];
  const statusAnnouncement = isStreaming
    ? "Génération en cours."
    : lastMessage?.status === "error"
      ? `Erreur : ${lastMessage.error ?? FALLBACK_ERROR}`
      : lastMessage?.status === "stopped"
        ? "Génération arrêtée."
        : lastMessage?.status === "done"
          ? "Réponse terminée."
          : "";

  return (
    <div className="flex h-dvh flex-col bg-background">
      {/* En-tête ---------------------------------------------------------- */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <RouteIcon className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold leading-tight tracking-tight">
              OmniRoute Chat
            </h1>
            <p className="hidden truncate text-xs text-muted sm:block">
              Chat IA gratuit, sans configuration
            </p>
          </div>
        </div>
        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted"
          title="Modèle utilisé (le sélecteur arrive dans une prochaine version)"
        >
          <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
          {DEFAULT_MODEL}
        </span>
      </header>

      {/* Région d'annonces pour lecteurs d'écran -------------------------- */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </div>

      {/* Conversation ---------------------------------------------------- */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="scroll-slim flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 sm:px-6">
          {messages.length === 0 ? (
            <Welcome onPick={(prompt) => void sendMessage(prompt)} />
          ) : (
            <div
              className="flex flex-1 flex-col gap-6 py-6"
              role="log"
              aria-label="Conversation"
            >
              {messages.map((message) => (
                <MessageItem key={message.id} message={message} />
              ))}
              <div ref={bottomRef} aria-hidden="true" />
            </div>
          )}
        </div>
      </div>

      {/* Zone de saisie --------------------------------------------------- */}
      <div className="shrink-0 bg-background px-4 pb-4 pt-1 sm:px-6 sm:pb-6">
        <form
          onSubmit={handleSubmit}
          className="mx-auto w-full max-w-3xl rounded-2xl border border-border bg-surface p-2 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-colors focus-within:border-accent/60"
        >
          <label htmlFor="chat-input" className="sr-only">
            Votre message
          </label>
          <textarea
            id="chat-input"
            ref={textareaRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            placeholder="Écrivez votre message…"
            autoFocus
            className="block max-h-[200px] w-full resize-none bg-transparent px-2.5 py-2 text-[15px] leading-6 text-foreground placeholder:text-muted focus:outline-none"
          />
          <div className="flex items-center justify-between gap-3 px-1 pt-1">
            <p className="hidden text-xs text-muted sm:block">
              <kbd className="font-sans font-medium">Entrée</kbd> pour envoyer ·{" "}
              <kbd className="font-sans font-medium">Maj+Entrée</kbd> pour une nouvelle ligne
            </p>
            <span className="sm:hidden" />
            {isStreaming ? (
              <button
                type="button"
                onClick={stopGeneration}
                aria-label="Arrêter la génération"
                className="inline-flex items-center gap-1.5 rounded-xl bg-surface-strong px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <StopIcon className="size-3.5" />
                Arrêter la génération
              </button>
            ) : (
              <button
                type="submit"
                disabled={input.trim().length === 0}
                aria-label="Envoyer le message"
                className="inline-flex size-9 items-center justify-center rounded-xl bg-accent text-accent-foreground transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-35"
              >
                <SendIcon className="size-4.5" />
              </button>
            )}
          </div>
        </form>
        <p className="mx-auto mt-2 hidden max-w-3xl text-center text-[11px] text-muted sm:block">
          Les réponses peuvent contenir des erreurs. Vérifiez les informations importantes.
        </p>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Écran d'accueil                                                            */
/* -------------------------------------------------------------------------- */

function Welcome({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
      <span className="mb-5 flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
        <RouteIcon className="size-6" />
      </span>
      <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
        Comment puis-je vous aider&nbsp;?
      </h2>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">
        Posez votre question : OmniRoute choisit automatiquement le meilleur fournisseur
        gratuit disponible, sans rien configurer.
      </p>
      <div className="mt-8 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
        {SUGGESTIONS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => onPick(prompt)}
            className="rounded-xl border border-border bg-surface px-3.5 py-3 text-left text-sm leading-snug text-foreground transition-colors hover:border-accent/50 hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Message                                                                    */
/* -------------------------------------------------------------------------- */

function MessageItem({ message }: { message: UiMessage }) {
  if (message.role === "user") {
    return (
      <div className="animate-rise flex justify-end">
        <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-surface-strong px-4 py-2.5 text-[15px] leading-relaxed text-foreground sm:max-w-[80%]">
          {message.content}
        </div>
      </div>
    );
  }

  const isWaiting = message.status === "streaming" && message.content.length === 0;

  return (
    <div className="animate-rise flex gap-3">
      <span
        className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent"
        aria-hidden="true"
      >
        <RouteIcon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="mb-1 text-xs font-medium text-muted">Assistant</p>

        {isWaiting ? (
          <div className="flex items-center gap-1.5 py-1" aria-label="Réflexion en cours">
            <span className="typing-dot size-1.5 rounded-full bg-muted" />
            <span
              className="typing-dot size-1.5 rounded-full bg-muted"
              style={{ animationDelay: "0.15s" }}
            />
            <span
              className="typing-dot size-1.5 rounded-full bg-muted"
              style={{ animationDelay: "0.3s" }}
            />
            <span className="ml-1 text-sm text-muted">Réflexion…</span>
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-foreground">
            {message.content}
            {message.status === "streaming" && (
              <span
                className="animate-blink ml-0.5 inline-block h-4 w-[0.5rem] translate-y-0.5 rounded-[2px] bg-foreground/70 align-baseline"
                aria-hidden="true"
              />
            )}
          </div>
        )}

        {message.status === "stopped" && (
          <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted">
            <StopIcon className="size-2.5" />
            {message.content
              ? "Génération arrêtée."
              : "Génération arrêtée avant tout texte reçu."}
          </p>
        )}

        {message.status === "error" && (
          <div
            role="alert"
            className="mt-2 flex items-start gap-2.5 rounded-xl border border-danger-border bg-danger-surface px-3.5 py-3 text-sm text-danger"
          >
            <AlertIcon className="mt-0.5 size-4 shrink-0" />
            <p className="leading-relaxed">{message.error ?? FALLBACK_ERROR}</p>
          </div>
        )}
      </div>
    </div>
  );
}
