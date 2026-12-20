/**
 * Utilitaires client (sans dépendance) pour lire un flux SSE au format OpenAI.
 */

/**
 * Parseur incrémental d'événements Server-Sent Events.
 * On lui pousse des morceaux de texte décodés ; il retourne les charges
 * `data` des événements complets (un événement se termine par une ligne vide).
 */
export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];

  /** Ajoute un morceau de flux et retourne les événements `data` complétés. */
  push(chunk: string): string[] {
    this.buffer += chunk;
    const events: string[] = [];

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
  flush(): string[] {
    const events: string[] = [];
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

  private processLine(line: string, events: string[]) {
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

    // Seul le champ `data` nous intéresse pour un flux de chat.
    if (field === "data") {
      this.dataLines.push(value);
    }
  }

  private dispatch(events: string[]) {
    if (this.dataLines.length > 0) {
      events.push(this.dataLines.join("\n"));
      this.dataLines = [];
    }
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

  if (chunk.error) {
    const err = chunk.error;
    if (typeof err === "string") return { text: "", error: err };
    if (typeof err === "object" && typeof (err as { message?: unknown }).message === "string") {
      return { text: "", error: (err as { message: string }).message };
    }
    return { text: "", error: "Erreur renvoyée par le fournisseur pendant la génération." };
  }

  const choice = chunk.choices?.[0];
  if (!choice) return { text: "" };
  const deltaText = choice.delta ? contentToText(choice.delta.content) : "";
  if (deltaText) return { text: deltaText };
  return { text: contentToText(choice.message?.content) };
}
