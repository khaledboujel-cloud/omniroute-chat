/**
 * Utilitaires HTTP serveur partagés par les routes API.
 */
import { ApiError } from "./api-error";

/**
 * Refuse les appels navigateur provenant d'une autre origine (protection
 * simple contre l'utilisation de nos routes depuis un site tiers).
 * Les clients sans en-tête Origin (curl, tests serveur) restent autorisés.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Lève une ApiError 403 si la requête vient d'une autre origine. */
export function assertSameOrigin(request: Request): void {
  if (!isSameOrigin(request)) {
    throw new ApiError(403, "FORBIDDEN_ORIGIN");
  }
}

/** En-têtes communs aux réponses JSON non cachables. */
export const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
};
