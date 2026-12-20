"use client";

/**
 * MessageList — affichage seul de la conversation (composant présentational).
 * Aucun état métier : tout vient de Chat.tsx (messages, chargement, envoi).
 */
import { memo, useDeferredValue, type RefObject } from "react";
import type { UiMessage } from "@/lib/types";
import { Markdown } from "./Markdown";
import { AlertIcon, RouteIcon, SpinnerIcon, StopIcon } from "./icons";

/** Suggestions affichées sur l'écran d'accueil (envoyées au clic). */
const SUGGESTIONS = [
  "Explique-moi les bases de TypeScript avec un exemple concret.",
  "Écris une fonction Python qui trie une liste par ordre alphabétique.",
  "Résume la théorie de la relativité simplement, pour un débutant.",
  "Propose-moi 5 idées de projet web réalisables en un week-end.",
];

interface MessageListProps {
  messages: UiMessage[];
  /** Vrai pendant le chargement d'une conversation depuis le serveur. */
  loading: boolean;
  onPickSuggestion: (prompt: string) => void;
  bottomRef: RefObject<HTMLDivElement | null>;
}

export function MessageList({
  messages,
  loading,
  onPickSuggestion,
  bottomRef,
}: MessageListProps) {
  if (loading) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-muted"
        role="status"
        aria-live="polite"
      >
        <SpinnerIcon className="size-6 animate-spin" />
        <p className="text-sm">Chargement de la conversation…</p>
      </div>
    );
  }

  if (messages.length === 0) {
    return <Welcome onPick={onPickSuggestion} />;
  }

  return (
    <div className="flex flex-1 flex-col gap-6 py-6" role="log" aria-label="Conversation">
      {messages.map((message) => (
        <MessageItem key={message.id} message={message} />
      ))}
      <div ref={bottomRef} aria-hidden="true" />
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

const MessageItem = memo(function MessageItem({ message }: { message: UiMessage }) {
  // Rendu du Markdown différé pendant le streaming : le flux arrive plus vite
  // que le navigateur ne peut re-analyser un long message, et cette valeur
  // « en retard » garde la saisie et le défilement fluides. Le contenu final
  // (hors streaming) est toujours affiché sans délai.
  const deferredContent = useDeferredValue(message.content);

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
  const isStreaming = message.status === "streaming";
  const renderedContent = isStreaming ? deferredContent : message.content;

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
          <>
            <Markdown content={renderedContent} />
            {isStreaming && (
              <span
                className="animate-blink mt-1 inline-block h-4 w-[0.5rem] rounded-[2px] bg-foreground/70"
                aria-hidden="true"
              />
            )}
          </>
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
            <p className="leading-relaxed">{message.error ?? "Une erreur inattendue est survenue."}</p>
          </div>
        )}
      </div>
    </div>
  );
});
