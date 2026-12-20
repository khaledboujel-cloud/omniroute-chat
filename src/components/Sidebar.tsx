"use client";

/**
 * Sidebar — barre latérale de l'historique (composant présentational).
 *
 * La liste des conversations appartient à Chat.tsx (chargée depuis le serveur) ;
 * la Sidebar ne conserve que l'état d'interface local : édition du titre en
 * cours, confirmation de suppression, et messages d'erreur de la ligne.
 * Sur mobile, elle s'affiche en tiroir (prop `open`) ; sur bureau, elle se
 * replie (prop `collapsed`).
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { TITLE_MAX_LENGTH, type ConversationSummary } from "@/lib/types";
import {
  CheckIcon,
  CloseIcon,
  PanelLeftIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SpinnerIcon,
  TrashIcon,
} from "./icons";

interface SidebarProps {
  conversations: ConversationSummary[];
  /** Chargement initial / rechargement de la liste. */
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewConversation: () => void;
  /** Renomme via l'API ; rejette avec un message lisible en cas d'échec. */
  onRename: (id: string, title: string) => Promise<void>;
  /** Supprime via l'API ; rejette avec un message lisible en cas d'échec. */
  onDelete: (id: string) => Promise<void>;
  /** Tiroir mobile ouvert. */
  open: boolean;
  /** Barre latérale repliée sur bureau. */
  collapsed: boolean;
  onCloseMobile: () => void;
  onCollapse: () => void;
}

export function Sidebar({
  conversations,
  loading,
  error,
  onRetry,
  searchQuery,
  onSearchChange,
  activeId,
  onSelect,
  onNewConversation,
  onRename,
  onDelete,
  open,
  collapsed,
  onCloseMobile,
  onCollapse,
}: SidebarProps) {
  // --- État d'interface local ---------------------------------------------
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const renameInputRef = useRef<HTMLInputElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Focus : champ de renommage, puis bouton « Annuler » de la confirmation.
  useEffect(() => {
    if (editingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (confirmingDeleteId) deleteCancelRef.current?.focus();
  }, [confirmingDeleteId]);

  // À l'ouverture du tiroir mobile, on place le focus sur la recherche.
  // rAF : l'aside vient de passer de `invisible` à `visible` (transition) et
  // un élément encore masqué ne peut pas recevoir le focus.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Si la ligne éditée / à supprimer n'est plus dans la liste (filtre, suppression),
  // son état local est simplement ignoré au rendu.
  const visibleEditingId =
    editingId && conversations.some((item) => item.id === editingId) ? editingId : null;
  const visibleConfirmingDeleteId =
    confirmingDeleteId && conversations.some((item) => item.id === confirmingDeleteId)
      ? confirmingDeleteId
      : null;

  // --- Actions locales ------------------------------------------------------
  /** La recherche modifie la liste visible : on referme l'édition en cours. */
  const handleSearchChange = (value: string) => {
    if (value !== searchQuery) {
      setEditingId(null);
      setTitleDraft("");
      setRowError(null);
      setConfirmingDeleteId(null);
    }
    onSearchChange(value);
  };
  const startRename = (conversation: ConversationSummary) => {
    setConfirmingDeleteId(null);
    setRowError(null);
    setTitleDraft(conversation.title);
    setEditingId(conversation.id);
  };

  const cancelRename = () => {
    setEditingId(null);
    setRowError(null);
  };

  const submitRename = async (event: FormEvent<HTMLFormElement>, id: string) => {
    event.preventDefault();
    if (busyId) return;
    const title = titleDraft.replace(/\s+/g, " ").trim();
    if (!title) {
      setRowError("Le titre ne peut pas être vide.");
      return;
    }
    setBusyId(id);
    setRowError(null);
    try {
      await onRename(id, title);
      setEditingId(null);
    } catch (renameError) {
      setRowError(
        renameError instanceof Error && renameError.message
          ? renameError.message
          : "Impossible de renommer la conversation.",
      );
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    setRowError(null);
    try {
      await onDelete(id);
      setConfirmingDeleteId(null);
    } catch (deleteError) {
      setRowError(
        deleteError instanceof Error && deleteError.message
          ? deleteError.message
          : "Impossible de supprimer la conversation.",
      );
    } finally {
      setBusyId(null);
    }
  };

  // Visibilité : tiroir mobile selon `open`, repli bureau selon `collapsed`.
  const visibility = `${open ? "visible" : "invisible"} ${collapsed ? "md:invisible" : "md:visible"}`;
  const trimmedQuery = searchQuery.trim();

  return (
    <>
      {/* Voile mobile : ferme le tiroir au clic. */}
      {open && (
        <div
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        id="sidebar"
        aria-label="Historique des conversations"
        className={[
          // Sur bureau, `md:static` remet la barre dans le flux ; `md:translate-x-0`
          // annule le décalage du tiroir mobile (la translation reste appliquée sinon).
          // `visibility` n'est volontairement pas dans la transition : elle doit
          // basculer immédiatement pour que le champ de recherche puisse recevoir
          // le focus dès l'ouverture du tiroir.
          "fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r border-border bg-surface transition-[transform,width,opacity] duration-200 ease-out md:static md:z-auto md:translate-x-0 md:max-w-none md:shadow-none",
          open ? "translate-x-0 shadow-xl" : "-translate-x-full",
          collapsed
            ? "md:w-0 md:overflow-hidden md:border-r-0 md:opacity-0"
            : "md:w-72 md:opacity-100",
          visibility,
        ].join(" ")}
      >
        {/* En-tête de la barre latérale */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <h2 className="text-sm font-semibold tracking-tight">Conversations</h2>
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Réduire la barre latérale"
            title="Réduire la barre latérale"
            className="hidden size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-strong hover:text-foreground md:inline-flex"
          >
            <PanelLeftIcon className="size-4.5" />
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Fermer l'historique"
            className="inline-flex size-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-strong hover:text-foreground md:hidden"
          >
            <CloseIcon className="size-4.5" />
          </button>
        </div>

        {/* Nouvelle conversation + recherche */}
        <div className="shrink-0 space-y-2 p-3">
          <button
            type="button"
            onClick={onNewConversation}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-background px-3 py-2 text-sm font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors hover:border-accent/50 hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <PlusIcon className="size-4" />
            Nouvelle conversation
          </button>

          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <label htmlFor="conversation-search" className="sr-only">
              Rechercher une conversation
            </label>
            <input
              id="conversation-search"
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && searchQuery) {
                  event.preventDefault();
                  event.stopPropagation();
                  handleSearchChange("");
                }
              }}
              placeholder="Rechercher…"
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-xl border border-border bg-background py-1.5 pl-8 pr-8 text-sm text-foreground placeholder:text-muted focus:border-accent/60 focus:outline-none"
            />
            {searchQuery && (                <button
                  type="button"
                  onClick={() => handleSearchChange("")}
                  aria-label="Effacer la recherche"
                className="absolute right-2 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-muted transition-colors hover:text-foreground"
              >
                <CloseIcon className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Liste des conversations */}
        <nav
          aria-label="Conversations"
          aria-busy={loading}
          className="scroll-slim min-h-0 flex-1 overflow-y-auto pb-3"
        >
          {loading && conversations.length === 0 ? (
            <div className="space-y-1.5 px-3" aria-hidden="true">
              <div className="h-9 animate-pulse rounded-lg bg-surface-strong" />
              <div className="h-9 animate-pulse rounded-lg bg-surface-strong opacity-70" />
              <div className="h-9 animate-pulse rounded-lg bg-surface-strong opacity-40" />
              <span className="sr-only">Chargement de l&apos;historique…</span>
            </div>
          ) : error ? (
            <div role="alert" className="mx-3 rounded-xl border border-danger-border bg-danger-surface px-3 py-3 text-xs leading-relaxed text-danger">
              <p>{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-2 rounded-md border border-danger-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-strong"
              >
                Réessayer
              </button>
            </div>
          ) : conversations.length === 0 ? (
            <div className="mx-3 rounded-xl border border-dashed border-border px-3 py-5 text-center">
              {trimmedQuery ? (
                <>
                  <p className="text-sm text-foreground">Aucun résultat</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Aucune conversation ne correspond à «&nbsp;{trimmedQuery}&nbsp;».
                  </p>
                  <button
                    type="button"
                    onClick={() => handleSearchChange("")}
                    className="mt-2.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-strong"
                  >
                    Effacer la recherche
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm text-foreground">Aucune conversation</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Posez votre première question : elle apparaîtra ici et sera conservée.
                  </p>
                </>
              )}
            </div>
          ) : (
            <ul className="space-y-0.5">
              {conversations.map((conversation) => {
                const isActive = conversation.id === activeId;
                const isBusy = busyId === conversation.id;

                // --- Mode renommage ---------------------------------------
                if (visibleEditingId === conversation.id) {
                  return (
                    <li key={conversation.id} className="px-2">
                      <form
                        onSubmit={(event) => void submitRename(event, conversation.id)}
                        className="rounded-lg border border-accent/60 bg-background p-1.5"
                      >
                        <label htmlFor={`rename-${conversation.id}`} className="sr-only">
                          Nouveau titre
                        </label>
                        <input
                          id={`rename-${conversation.id}`}
                          ref={renameInputRef}
                          value={titleDraft}
                          onChange={(event) => {
                            setTitleDraft(event.target.value);
                            if (rowError) setRowError(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              cancelRename();
                            }
                          }}
                          maxLength={TITLE_MAX_LENGTH}
                          disabled={isBusy}
                          autoComplete="off"
                          className="w-full rounded-md bg-surface px-2 py-1.5 text-sm text-foreground focus:outline-none disabled:opacity-60"
                        />
                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <span className="px-0.5 text-[11px] text-muted">
                            {titleDraft.length}/{TITLE_MAX_LENGTH}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="submit"
                              disabled={isBusy}
                              aria-label="Enregistrer le titre"
                              title="Enregistrer"
                              className="inline-flex size-7 items-center justify-center rounded-md bg-accent text-accent-foreground transition-colors hover:bg-accent-hover disabled:opacity-50"
                            >
                              {isBusy ? (
                                <SpinnerIcon className="size-3.5 animate-spin" />
                              ) : (
                                <CheckIcon className="size-4" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={cancelRename}
                              disabled={isBusy}
                              aria-label="Annuler le renommage"
                              title="Annuler"
                              className="inline-flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-strong hover:text-foreground disabled:opacity-50"
                            >
                              <CloseIcon className="size-4" />
                            </button>
                          </div>
                        </div>
                        {rowError && (
                          <p role="alert" className="mt-1.5 px-0.5 text-xs leading-snug text-danger">
                            {rowError}
                          </p>
                        )}
                      </form>
                    </li>
                  );
                }

                // --- Mode confirmation de suppression ----------------------
                if (visibleConfirmingDeleteId === conversation.id) {
                  return (
                    <li key={conversation.id} className="px-2">
                      <div
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            setConfirmingDeleteId(null);
                            setRowError(null);
                          }
                        }}
                        className="rounded-lg border border-danger-border bg-danger-surface p-2.5"
                      >
                        <p className="text-xs leading-relaxed text-foreground">
                          Supprimer «&nbsp;<span className="font-medium">{conversation.title}</span>
                          &nbsp;» et tous ses messages&nbsp;?
                        </p>
                        <div className="mt-2 flex justify-end gap-1.5">
                          <button
                            ref={deleteCancelRef}
                            type="button"
                            onClick={() => {
                              setConfirmingDeleteId(null);
                              setRowError(null);
                            }}
                            disabled={isBusy}
                            className="rounded-md px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-background disabled:opacity-50"
                          >
                            Annuler
                          </button>
                          <button
                            type="button"
                            onClick={() => void confirmDelete(conversation.id)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1.5 rounded-md bg-danger px-2.5 py-1 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isBusy && <SpinnerIcon className="size-3 animate-spin" />}
                            {isBusy ? "Suppression…" : "Supprimer"}
                          </button>
                        </div>
                        {rowError && (
                          <p role="alert" className="mt-1.5 text-xs leading-snug text-danger">
                            {rowError}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                }

                // --- Ligne normale -----------------------------------------
                return (
                  <li key={conversation.id} className="px-2">
                    <div
                      className={`group flex items-center gap-0.5 rounded-lg transition-colors ${
                        isActive ? "bg-surface-strong" : "hover:bg-surface-strong/70"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelect(conversation.id)}
                        aria-current={isActive ? "true" : undefined}
                        title={conversation.title}
                        className="min-w-0 flex-1 truncate rounded-lg px-2.5 py-2 text-left text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                      >
                        {conversation.title}
                      </button>
                      <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => startRename(conversation)}
                          aria-label={`Renommer « ${conversation.title} »`}
                          title="Renommer"
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                        >
                          <PencilIcon className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setRowError(null);
                            setConfirmingDeleteId(conversation.id);
                          }}
                          aria-label={`Supprimer « ${conversation.title} »`}
                          title="Supprimer"
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-background hover:text-danger focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                        >
                          <TrashIcon className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        <p className="shrink-0 border-t border-border px-3 py-2 text-[11px] leading-relaxed text-muted">
          Historique enregistré localement (SQLite).
        </p>
      </aside>
    </>
  );
}
