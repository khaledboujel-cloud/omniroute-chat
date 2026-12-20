/**
 * Erreurs d'API normalisées, partagées par toutes les routes serveur.
 *
 * Toute route doit répondre en JSON `{ error: { code, message, detail? } }`
 * avec un statut HTTP explicite ; jamais de page HTML ni de secret.
 */
import { unstable_rethrow } from "next/navigation";
import { apiErrorBody, type ApiErrorBody, type ApiErrorCode } from "./types";

const DEFAULT_ERROR_MESSAGES: Record<ApiErrorCode, string> = {
  CONFIG:
    "Le serveur n'est pas configuré : renseignez OMNIROUTE_BASE_URL et OMNIROUTE_API_KEY dans .env.local.",
  FORBIDDEN_ORIGIN: "Requête refusée : origine non autorisée.",
  INVALID_REQUEST: "Requête invalide.",
  NOT_FOUND: "Ressource introuvable.",
  AUTH: "Clé API OmniRoute refusée. Vérifiez OMNIROUTE_API_KEY dans .env.local.",
  RATE_LIMIT:
    "Quota épuisé chez les fournisseurs (429). Réessayez dans quelques instants ou changez de modèle.",
  NO_PROVIDER:
    "Aucun fournisseur éligible n'est disponible pour le moment (503). Vérifiez vos fournisseurs connectés dans OmniRoute.",
  UNREACHABLE:
    "Impossible de joindre OmniRoute. Vérifiez qu'il est démarré et que OMNIROUTE_BASE_URL est correcte.",
  TIMEOUT:
    "OmniRoute n'a pas répondu à temps. Le service est peut-être surchargé : réessayez.",
  UPSTREAM: "OmniRoute a renvoyé une erreur inattendue.",
  INTERNAL: "Erreur interne inattendue.",
};

/** Erreur applicative portant un statut HTTP et un code normalisé. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message?: string,
    public readonly detail?: string,
  ) {
    super(message ?? DEFAULT_ERROR_MESSAGES[code]);
    this.name = "ApiError";
  }

  /** Convertit l'erreur en réponse JSON propre, avec en-têtes additionnels éventuels. */
  toResponse(extraHeaders?: Record<string, string>): Response {
    const body: ApiErrorBody = apiErrorBody(this.code, this.message, this.detail);
    return Response.json(body, {
      status: this.status,
      headers: { "Cache-Control": "no-store", ...extraHeaders },
    });
  }
}

/**
 * Transforme n'importe quelle erreur attrapée dans une route en réponse JSON.
 * Les erreurs inconnues sont journalisées (message seul) et masquées en 500.
 */
export function errorResponse(
  error: unknown,
  context: string,
  extraHeaders?: Record<string, string>,
): Response {
  // Laisse Next.js gérer ses erreurs internes (bailout de prérendu dynamique,
  // redirections…) : elles ne doivent jamais être transformées en 500 JSON.
  unstable_rethrow(error);
  if (error instanceof ApiError) {
    return error.toResponse(extraHeaders);
  }
  console.error(
    `[${context}] Erreur inattendue :`,
    error instanceof Error ? error.message : "erreur inconnue",
  );
  return new ApiError(500, "INTERNAL").toResponse(extraHeaders);
}

/** Lit et valide un corps JSON ; lève une ApiError 400 si le JSON est invalide. */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown;
  } catch {
    throw new ApiError(
      400,
      "INVALID_REQUEST",
      "Le corps de la requête doit être un JSON valide.",
    );
  }
}
