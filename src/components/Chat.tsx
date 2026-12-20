"use client";

/**
 * Chat — conteneur principal de l'application (unique propriétaire de l'état).
 *
 * Répartition des responsabilités :
 * - le serveur (SQLite) est la source de vérité de l'historique : la liste des
 *   conversations et les messages affichés sont toujours chargés depuis l'API ;
 * - Chat.tsx orchestre : liste + recherche, conversation active, envoi et
 *   lecture du flux SSE, annulation, rechargements de synchronisation ;
 * - Sidebar.tsx et MessageList.tsx sont présentational : ils reçoivent des
 *   props et ne détiennent aucun état métier ;
 * - la clé OmniRoute n'existe jamais ici : seul /api/chat est appelé.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  conversationsApi,
  isAbortError,
  modelsApi,
  readApiErrorMessage,
} from "@/lib/api-client";
import { parseStreamChunk, SseParser, type SseEvent } from "@/lib/sse";
import {
  type ConversationMessage,
  type ConversationSummary,
  type ModelInfo,
  type UiMessage,
} from "@/lib/types";
import { useChatSettings } from "@/lib/use-chat-settings";
import {
  AlertIcon,
  PanelLeftIcon,
  RouteIcon,
  SendIcon,
  SettingsIcon,
  StopIcon,
} from "./icons";
import { MessageList } from "./MessageList";
import { SettingsPanel } from "./SettingsPanel";
import { Sidebar } from "./Sidebar";

const FALLBACK_ERROR = "Une erreur inattendue est survenue. Réessayez.";
const SIDEBAR_STORAGE_KEY = "omniroute-chat:sidebar-collapsed";
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const DESKTOP_MEDIA_QUERY = "(min-width: 768px)";

/* -------------------------------------------------------------------------- */
/* Détection du format bureau (matchMedia via useSyncExternalStore).            */
/* -------------------------------------------------------------------------- */
function subscribeDesktop(onChange: () => void): () => void {
  const mediaQuery = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mediaQuery.addEventListener("change", onChange);
  return () => mediaQuery.removeEventListener("change", onChange);
}

function getDesktopSnapshot(): boolean {
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

/** Côté serveur / hydratation : on suppose le format bureau. */
function getDesktopServerSnapshot(): boolean {
  return true;
}

/* -------------------------------------------------------------------------- */
/* Préférence « barre latérale repliée » : petite source externe (localStorage) */
/* lue via useSyncExternalStore pour éviter tout décalage d'hydratation.        */
/* -------------------------------------------------------------------------- */
const sidebarPreferenceListeners = new Set<() => void>();

function subscribeSidebarPreference(onChange: () => void): () => void {
  sidebarPreferenceListeners.add(onChange);
  return () => {
    sidebarPreferenceListeners.delete(onChange);
  };
}

function getSidebarCollapsedSnapshot(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Côté serveur / hydratation : barre latérale dépliée par défaut. */
function getSidebarCollapsedServerSnapshot(): boolean {
  return false;
}

function setSidebarCollapsedPreference(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Stockage indisponible : la préférence ne sera simplement pas conservée.
  }
  for (const listener of sidebarPreferenceListeners) listener();
}

/** Identifiant local (les ids serveur ne servent qu'au rechargement). */
function createLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `local-${crypto.randomUUID()}`;
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Convertit un message persisté en message affichable. */
function toUiMessage(message: ConversationMessage): UiMessage {
  return {
    id: `srv-${message.id}`,
    role: message.role,
    content: message.content,
    status: "done",
  };
}

/** Lit l'identifiant de conversation dans l'URL (?c=…) pour restaurer au rechargement. */
function readConversationIdFromUrl(): string | null {
  const value = new URLSearchParams(window.location.search).get("c");
  return value && CONVERSATION_ID_PATTERN.test(value) ? value : null;
}

/** Reflète la conversation active dans l'URL sans navigation Next.js. */
function writeConversationIdToUrl(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("c", id);
  else url.searchParams.delete("c");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

export function Chat() {
  /* ---------------------------------------------------------------------- */
  /* État : historique (serveur) et conversation active                      */
  /* ---------------------------------------------------------------------- */
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  /* ---------------------------------------------------------------------- */
  /* État : saisie, génération, barre latérale, réglages                     */
  /* ---------------------------------------------------------------------- */
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false); // tiroir mobile
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { settings, updateSettings, resetSettings } = useChatSettings();
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  // Repli de la barre latérale sur bureau (préférence persistée dans localStorage).
  const sidebarCollapsed = useSyncExternalStore(
    subscribeSidebarPreference,
    getSidebarCollapsedSnapshot,
    getSidebarCollapsedServerSnapshot,
  );
  // Format bureau (≥ 768 px) : pilote l'ouverture du tiroir et aria-expanded.
  const isDesktop = useSyncExternalStore(
    subscribeDesktop,
    getDesktopSnapshot,
    getDesktopServerSnapshot,
  );

  /* ---------------------------------------------------------------------- */
  /* Refs : valeurs synchrones et handles                                    */
  /* ---------------------------------------------------------------------- */
  const activeIdRef = useRef<string | null>(null);
  const searchRef = useRef(searchQuery);
  const abortRef = useRef<AbortController | null>(null);
  /** Verrou synchrone : empêche deux envois simultanés avant le re-rendu. */
  const streamingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  /** Vrai tant que l'utilisateur est proche du bas : auto-scroll intelligent. */
  const stickToBottomRef = useRef(true);
  const listAbortRef = useRef<AbortController | null>(null);
  /** Numéro de chargement : ignore les réponses de conversation obsolètes. */
  const loadSeqRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    searchRef.current = searchQuery;
  }, [searchQuery]);

  /* ---------------------------------------------------------------------- */
  /* Historique : chargement, recherche, synchronisation                     */
  /* ---------------------------------------------------------------------- */

  /** Charge la liste depuis le serveur (annule toute requête de liste en cours). */
  const loadConversations = useCallback(async (query: string) => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    try {
      const list = await conversationsApi.list(query, controller.signal);
      if (controller.signal.aborted) return;
      setConversations(list);
      setConversationsError(null);
    } catch (error) {
      if (isAbortError(error)) return;
      setConversationsError(
        error instanceof Error && error.message
          ? error.message
          : "Impossible de charger l'historique.",
      );
    } finally {
      if (listAbortRef.current === controller) {
        listAbortRef.current = null;
        setConversationsLoading(false);
      }
    }
  }, []);

  /** Rafraîchit la liste après une génération (ordre, titre, nouvelle conversation). */
  const refreshConversationsSoon = useCallback(
    (delay = 150) => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        void loadConversations(searchRef.current);
      }, delay);
    },
    [loadConversations],
  );

  // Recherche : chargement immédiat si le champ est vide, sinon anti-rebond.
  // Le chargement est planifié hors du corps de l'effet (setTimeout 0 / 220 ms).
  useEffect(() => {
    const timer = setTimeout(
      () => void loadConversations(searchQuery),
      searchQuery ? 220 : 0,
    );
    return () => clearTimeout(timer);
  }, [searchQuery, loadConversations]);

  // Nettoyage au démontage : requêtes et minuteurs en attente.
  useEffect(
    () => () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      listAbortRef.current?.abort();
      modelsAbortRef.current?.abort();
    },
    [],
  );

  /* ---------------------------------------------------------------------- */
  /* Barre latérale                                                          */
  /* ---------------------------------------------------------------------- */

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsedPreference(!sidebarCollapsed);
  }, [sidebarCollapsed]);

  // Le bouton de l'en-tête ouvre le tiroir sur mobile et replie la barre sur bureau.
  const handleSidebarToggle = useCallback(() => {
    if (isDesktop) toggleSidebarCollapsed();
    else setSidebarOpen(true);
  }, [isDesktop, toggleSidebarCollapsed]);

  const closeMobileSidebar = useCallback(() => {
    setSidebarOpen(false);
    sidebarToggleRef.current?.focus();
  }, []);

  // Échap ferme le tiroir mobile.
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") closeMobileSidebar();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, closeMobileSidebar]);

  /* ---------------------------------------------------------------------- */
  /* Réglages et modèles disponibles                                         */
  /* ---------------------------------------------------------------------- */

  /** Charge la liste des modèles (relayée par /api/models) avec annulation. */
  const loadModels = useCallback(async () => {
    modelsAbortRef.current?.abort();
    const controller = new AbortController();
    modelsAbortRef.current = controller;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const list = await modelsApi.list(controller.signal);
      if (controller.signal.aborted) return;
      setModels(list);
      setModelsLoaded(true);
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return;
      setModelsError(
        error instanceof Error && error.message
          ? error.message
          : "Impossible de charger les modèles disponibles.",
      );
    } finally {
      if (modelsAbortRef.current === controller) {
        modelsAbortRef.current = null;
        setModelsLoading(false);
      }
    }
  }, []);

  const openSettings = useCallback(() => {
    setSidebarOpen(false);
    setSettingsOpen(true);
    if (!modelsLoaded && !modelsLoading) void loadModels();
  }, [loadModels, modelsLoaded, modelsLoading]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    requestAnimationFrame(() => settingsButtonRef.current?.focus());
  }, []);

  /** Ctrl/Cmd+K : ouvre la barre latérale si besoin et place le focus sur la recherche. */
  const focusSearch = useCallback(() => {
    setSettingsOpen(false);
    if (isDesktop) {
      if (sidebarCollapsed) setSidebarCollapsedPreference(false);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => document.getElementById("conversation-search")?.focus());
      });
    } else {
      setSidebarOpen(true);
    }
  }, [isDesktop, sidebarCollapsed]);

  // Raccourcis clavier globaux : Ctrl/Cmd+, (réglages) et Ctrl/Cmd+K (recherche).
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key === ",") {
        event.preventDefault();
        openSettings();
      } else if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        focusSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openSettings, focusSearch]);

  /* ---------------------------------------------------------------------- */
  /* Conversation active                                                     */
  /* ---------------------------------------------------------------------- */

  /** Change la conversation active (état + ref + URL). */
  const applyActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
    writeConversationIdToUrl(id);
  }, []);

  /** Libère l'état de génération si (et seulement si) c'est encore ce flux. */
  const releaseStream = useCallback((controller: AbortController) => {
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    streamingRef.current = false;
    setIsStreaming(false);
    textareaRef.current?.focus();
  }, []);

  /** Annule la génération en cours ; le serveur enregistre le texte déjà reçu. */
  const stopActiveStream = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /** Ouvre une conversation : charge ses messages depuis le serveur. */
  const openConversation = useCallback(
    async (id: string, force = false) => {
      setSidebarOpen(false);
      // Même conversation : rien à recharger (on ne coupe pas une génération en cours),
      // sauf demande explicite de réessai après une erreur de chargement.
      if (activeIdRef.current === id && !force) {
        textareaRef.current?.focus();
        return;
      }

      stopActiveStream(); // quitter une génération en cours la conserve côté serveur
      applyActiveId(id);
      stickToBottomRef.current = true;
      setLoadError(null);
      setIsLoadingMessages(true);
      setMessages([]);

      const seq = ++loadSeqRef.current;
      try {
        const detail = await conversationsApi.get(id);
        if (seq !== loadSeqRef.current) return;
        setMessages(detail.messages.map(toUiMessage));
        // Resynchronise la ligne de la liste (titre IA arrivé entre-temps, etc.).
        setConversations((previous) =>
          previous.map((item) => (item.id === id ? detail.conversation : item)),
        );
      } catch (error) {
        if (seq !== loadSeqRef.current || isAbortError(error)) return;
        if (error instanceof Error && "status" in error && (error as { status?: number }).status === 404) {
          // Conversation supprimée (autre onglet, par exemple) : on nettoie.
          setConversations((previous) => previous.filter((item) => item.id !== id));
          applyActiveId(null);
          setLoadError("Cette conversation n'existe plus.");
        } else {
          setLoadError(
            error instanceof Error && error.message
              ? error.message
              : "Impossible de charger la conversation.",
          );
        }
      } finally {
        if (seq === loadSeqRef.current) setIsLoadingMessages(false);
      }
    },
    [applyActiveId, stopActiveStream],
  );

  /** Nouvelle conversation : brouillon local, la ligne sera créée au premier message. */
  const startNewConversation = useCallback(() => {
    stopActiveStream();
    loadSeqRef.current++;
    applyActiveId(null);
    setMessages([]);
    setLoadError(null);
    setIsLoadingMessages(false);
    setSidebarOpen(false);
    stickToBottomRef.current = true;
    textareaRef.current?.focus();
  }, [applyActiveId, stopActiveStream]);

  /** Renommage : met à jour la ligne avec la version renvoyée par le serveur. */
  const handleRename = useCallback(async (id: string, title: string) => {
    const updated = await conversationsApi.rename(id, title);
    setConversations((previous) =>
      previous.map((item) =>
        item.id === id ? { ...item, title: updated.title, updatedAt: updated.updatedAt } : item,
      ),
    );
  }, []);

  /** Suppression : retire la ligne ; si c'était la conversation active, on revient à l'accueil. */
  const handleDelete = useCallback(
    async (id: string) => {
      await conversationsApi.remove(id);
      setConversations((previous) => previous.filter((item) => item.id !== id));
      if (activeIdRef.current === id) {
        stopActiveStream();
        loadSeqRef.current++;
        applyActiveId(null);
        setMessages([]);
        setLoadError(null);
        setIsLoadingMessages(false);
      }
      // Resynchronise la liste (annule un éventuel rafraîchissement antérieur à la suppression).
      void loadConversations(searchRef.current);
    },
    [applyActiveId, loadConversations, stopActiveStream],
  );

  // Au montage : ouvre la conversation indiquée dans l'URL (?c=…), sinon accueil.
  useEffect(() => {
    const fromUrl = readConversationIdFromUrl();
    if (!fromUrl) return;
    const timer = setTimeout(() => void openConversation(fromUrl), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- uniquement au montage
  }, []);

  /* ---------------------------------------------------------------------- */
  /* Envoi d'un message et lecture du flux SSE                               */
  /* ---------------------------------------------------------------------- */

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || streamingRef.current || isLoadingMessages) return;

      // null = brouillon : le serveur créera la conversation et renverra son id.
      const targetId = activeIdRef.current;
      const userMessage: UiMessage = {
        id: createLocalId(),
        role: "user",
        content: text,
        status: "done",
      };
      const assistantId = createLocalId();

      setInput("");
      streamingRef.current = true;
      setIsStreaming(true);
      setLoadError(null);
      stickToBottomRef.current = true;
      setMessages((previous) => [
        ...previous,
        userMessage,
        { id: assistantId, role: "assistant", content: "", status: "streaming" },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      // Objet mutable : TS ne suit pas les mutations faites dans une closure.
      const streamState: {
        resolvedConversationId: string | null;
        finished: boolean;
      } = { resolvedConversationId: targetId, finished: false };

      /**
       * Termine la génération une seule fois : statut du message + libération
       * de l'état « en cours ». Le flux peut ensuite rester ouvert le temps que
       * l'événement `title` arrive (émis après [DONE]).
       */
      const finishMessage = (
        status: "done" | "error" | "stopped",
        errorMessage?: string,
      ) => {
        if (streamState.finished) return;
        streamState.finished = true;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === assistantId && message.status === "streaming"
              ? { ...message, status, error: errorMessage }
              : message,
          ),
        );
        releaseStream(controller);
      };

      const handleEvents = (events: SseEvent[]) => {
        for (const event of events) {
          // Événement applicatif : nouveau titre généré par l'IA.
          if (event.event === "title") {
            try {
              const payload = JSON.parse(event.data) as { title?: unknown };
              const title = typeof payload.title === "string" ? payload.title : null;
              const conversationId = streamState.resolvedConversationId;
              if (title && conversationId) {
                setConversations((previous) =>
                  previous.map((item) =>
                    item.id === conversationId ? { ...item, title } : item,
                  ),
                );
              }
            } catch {
              // Événement illisible : ignoré.
            }
            continue;
          }
          if (event.event !== "message") continue;

          const data = event.data;
          if (data === "[DONE]") {
            // Réponse complète : on libère tout de suite la saisie, sans attendre le titre.
            finishMessage("done");
            continue;
          }

          const { text: delta, error } = parseStreamChunk(data);
          if (error) {
            finishMessage("error", error);
            continue;
          }
          if (delta && !streamState.finished) {
            setMessages((previous) =>
              previous.map((message) =>
                message.id === assistantId
                  ? { ...message, content: message.content + delta }
                  : message,
              ),
            );
          }
        }
      };

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: targetId,
            content: text,
            model: settings.model,
            ...(settings.systemPrompt.trim()
              ? { systemPrompt: settings.systemPrompt.trim() }
              : {}),
            temperature: settings.temperature,
            ...(settings.maxTokens !== null ? { maxTokens: settings.maxTokens } : {}),
          }),
          signal: controller.signal,
        });

        // Nouvelle conversation créée par le serveur : on adopte son identifiant
        // (sauf si l'utilisateur a déjà ouvert autre chose entre-temps).
        const createdId = response.headers.get("x-conversation-id");
        if (createdId && targetId === null && activeIdRef.current === null) {
          streamState.resolvedConversationId = createdId;
          applyActiveId(createdId);
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok || !contentType.includes("text/event-stream") || !response.body) {
          throw new Error(await readApiErrorMessage(response));
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseParser();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            handleEvents(parser.push(decoder.decode(value, { stream: true })));
          }
          handleEvents(parser.push(decoder.decode()));
          handleEvents(parser.flush());
        } finally {
          reader.releaseLock();
        }

        // Flux terminé sans [DONE] (certains fournisseurs) : la réponse est complète.
        finishMessage("done");
        refreshConversationsSoon(100);
      } catch (error) {
        if (streamState.finished) {
          // Réponse déjà complète : seule la lecture du titre a échoué.
          releaseStream(controller);
          refreshConversationsSoon(100);
        } else if (controller.signal.aborted) {
          // Arrêt demandé : on conserve le texte déjà reçu (enregistré par le serveur).
          finishMessage("stopped");
          refreshConversationsSoon(300);
          // Le titre IA peut aboutir juste après l'arrêt : second rafraîchissement.
          setTimeout(() => void loadConversations(searchRef.current), 2600);
        } else {
          const message =
            error instanceof Error && error.message.trim()
              ? error.message
              : FALLBACK_ERROR;
          finishMessage("error", message);
          // La conversation et le message utilisateur existent côté serveur : on resynchronise.
          refreshConversationsSoon(100);
        }
      }
    },
    [
      applyActiveId,
      isLoadingMessages,
      loadConversations,
      refreshConversationsSoon,
      releaseStream,
      settings,
    ],
  );

  /* ---------------------------------------------------------------------- */
  /* Saisie et défilement                                                    */
  /* ---------------------------------------------------------------------- */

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

  /* ---------------------------------------------------------------------- */
  /* Rendu                                                                   */
  /* ---------------------------------------------------------------------- */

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

  const activeTitle =
    activeId !== null
      ? (conversations.find((item) => item.id === activeId)?.title ?? null)
      : null;

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <Sidebar
        conversations={conversations}
        loading={conversationsLoading}
        error={conversationsError}
        onRetry={() => {
          setConversationsLoading(true);
          void loadConversations(searchRef.current);
        }}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        activeId={activeId}
        onSelect={(id) => void openConversation(id)}
        onNewConversation={startNewConversation}
        onRename={handleRename}
        onDelete={handleDelete}
        open={sidebarOpen}
        collapsed={sidebarCollapsed}
        onCloseMobile={closeMobileSidebar}
        onCollapse={toggleSidebarCollapsed}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* En-tête ---------------------------------------------------------- */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
            <button
              ref={sidebarToggleRef}
              type="button"
              onClick={handleSidebarToggle}
              aria-label="Afficher ou masquer l'historique des conversations"
              aria-controls="sidebar"
              aria-expanded={isDesktop ? !sidebarCollapsed : sidebarOpen}
              title="Historique des conversations"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-foreground"
            >
              <PanelLeftIcon className="size-5" />
            </button>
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
            {activeTitle && (
              <>
                <span className="mx-0.5 hidden shrink-0 text-border sm:inline" aria-hidden="true">
                  /
                </span>
                <span
                  className="hidden min-w-0 truncate text-sm text-muted lg:inline"
                  title={activeTitle}
                >
                  {activeTitle}
                </span>
              </>
            )}
          </div>
          <button
            ref={settingsButtonRef}
            type="button"
            onClick={openSettings}
            aria-label={`Modèle et réglages du chat (modèle actuel : ${settings.model})`}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            title="Modèle et réglages du chat (Ctrl+,)"
            className="inline-flex max-w-[48vw] shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted transition-colors hover:border-accent/50 hover:bg-surface-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
            <span className="truncate">{settings.model}</span>
            <SettingsIcon className="size-3.5 shrink-0" />
          </button>
        </header>

        {/* Région d'annonces pour lecteurs d'écran -------------------------- */}
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {statusAnnouncement}
        </div>

        {/* Conversation ---------------------------------------------------- */}
        {loadError ? (
          <div className="scroll-slim flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center gap-3 px-4 py-10 text-center">
              <AlertIcon className="size-6 text-danger" />
              <p role="alert" className="text-sm text-danger">
                {loadError}
              </p>
              {activeId && (
                <button
                  type="button"
                  onClick={() => void openConversation(activeId, true)}
                  className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-surface-strong"
                >
                  Réessayer
                </button>
              )}
            </div>
          </div>
        ) : (
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="scroll-slim flex-1 overflow-y-auto"
          >
            <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 sm:px-6">
              <MessageList
                messages={messages}
                loading={isLoadingMessages}
                onPickSuggestion={(prompt) => void sendMessage(prompt)}
                bottomRef={bottomRef}
              />
            </div>
          </div>
        )}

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
              placeholder={isLoadingMessages ? "Chargement de la conversation…" : "Écrivez votre message…"}
              autoFocus
              disabled={isLoadingMessages}
              className="block max-h-[200px] w-full resize-none bg-transparent px-2.5 py-2 text-[15px] leading-6 text-foreground placeholder:text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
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
                  onClick={stopActiveStream}
                  aria-label="Arrêter la génération"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-surface-strong px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <StopIcon className="size-3.5" />
                  Arrêter la génération
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={input.trim().length === 0 || isLoadingMessages}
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

      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          onChange={updateSettings}
          onReset={resetSettings}
          onClose={closeSettings}
          models={models}
          modelsLoading={modelsLoading}
          modelsError={modelsError}
          onRetryModels={() => void loadModels()}
        />
      )}
    </div>
  );
}
