/**
 * Utilitaires client (sans dépendance) pour lire un flux SSE au format OpenAI.
 */

/** Événement SSE complet : type (`message` par défaut) et charge `data`. */
export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Parseur incrémental d'événements Server-Sent Events.
 * On lui pousse des morceaux de texte décodés ; il retourne les événements
 * complets (un événement se termine par une ligne vide), avec leur type
 * (`message` par défaut, ou `title` pour nos événements applicatifs).
 */
export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventType: string | null = null;

  /** Ajoute un morceau de flux et retourne les événements complétés. */
  push(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const events: SseEvent[] = [];

    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.processLine(line, events);
      newlineIndex = this.buffer.indexOf("\n");
    }

    return events;
  }

  /** À appeler en fin de flux : traite une dernière ligne sans saut de ligne final. */
  flush(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      let line = this.buffer;
      this.buffer = "";
      if (line.endsWith("\r")) line = line.slice(0, -1);
      this.processLine(line, events);
    }
    // Un événement en attente sans ligne vide finale est tout de même émis.
    this.dispatch(events);
    return events;
  }

  private processLine(line: string, events: SseEvent[]) {
    // Ligne vide = fin de l'événement courant.
    if (line === "") {
      this.dispatch(events);
      return;
    }
    // Commentaire / keep-alive (`: ping`).
    if (line.startsWith(":")) return;

    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") {
      this.dataLines.push(value);
    } else if (field === "event") {
      this.eventType = value;
    }
    // `id`, `retry` et champs inconnus : ignorés (inutiles pour le chat).
  }

  private dispatch(events: SseEvent[]) {
    if (this.dataLines.length > 0) {
      events.push({
        event: this.eventType ?? "message",
        data: this.dataLines.join("\n"),
      });
    }
    // Le type d'événement ne s'applique qu'à l'événement en cours.
    this.dataLines = [];
    this.eventType = null;
  }
}

/** Forme minimale d'un chunk de streaming OpenAI. */
interface StreamChunk {
  choices?: {
    delta?: { content?: unknown; reasoning_content?: unknown };
    message?: { content?: unknown };
  }[];
  error?: unknown;
}

/** Extrait le texte d'un contenu qui peut être une chaîne ou un tableau de parties. */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const text = (part as { text?: unknown }).text;
          if (typeof text === "string") return text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

/** Transforme une charge d'erreur glissée dans le flux en message lisible. */
function describeStreamError(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return "Erreur renvoyée par le fournisseur pendant la génération.";
}

/**
 * Extrait le texte ajouté par un chunk SSE.
 * - `delta.content` : cas standard du streaming ;
 * - `message.content` : filet de sécurité pour certains fournisseurs ;
 * - `error` : message d'erreur éventuel glissé dans le flux.
 */
export function parseStreamChunk(data: string): { text: string; error?: string } {
  if (data === "[DONE]") return { text: "" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    // Ligne non JSON (keep-alive exotique…) : on l'ignore silencieusement.
    return { text: "" };
  }

  if (!parsed || typeof parsed !== "object") return { text: "" };
  const chunk = parsed as StreamChunk;

  if (chunk.error) return { text: "", error: describeStreamError(chunk.error) };

  const choice = chunk.choices?.[0];
  if (!choice) return { text: "" };
  const deltaText = choice.delta ? contentToText(choice.delta.content) : "";
  if (deltaText) return { text: deltaText };
  return { text: contentToText(choice.message?.content) };
}
