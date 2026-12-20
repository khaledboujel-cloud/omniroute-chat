/**
 * /api/conversations/[id]
 *   GET    → conversation + messages (rechargement / changement de conversation)
 *   PATCH  → renomme la conversation  { title }
 *   DELETE → supprime la conversation et ses messages (cascade)
 */
import { ApiError, errorResponse, readJsonBody } from "@/lib/api-error";
import {
  deleteConversation,
  getConversationDetail,
  renameConversation,
} from "@/lib/db/conversations";
import { assertSameOrigin, NO_STORE_HEADERS } from "@/lib/http";
import { isConversationId, normalizeTitle } from "@/lib/validation";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Valide l'identifiant reçu dans l'URL ; 404 s'il est mal formé. */
async function resolveId(context: RouteContext): Promise<string> {
  const { id } = await context.params;
  if (!isConversationId(id)) {
    throw new ApiError(404, "NOT_FOUND", "Conversation introuvable.");
  }
  return id;
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const id = await resolveId(context);
    const detail = getConversationDetail(id);
    if (!detail) {
      throw new ApiError(404, "NOT_FOUND", "Conversation introuvable.");
    }
    return Response.json(detail, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error, "api/conversations/[id]");
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    assertSameOrigin(request);
    const id = await resolveId(context);

    const body = await readJsonBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "INVALID_REQUEST", "Le corps de la requête doit être un objet JSON.");
    }
    const title = normalizeTitle((body as Record<string, unknown>).title);

    const conversation = renameConversation(id, title);
    if (!conversation) {
      throw new ApiError(404, "NOT_FOUND", "Conversation introuvable.");
    }
    return Response.json({ conversation }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error, "api/conversations/[id]");
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    assertSameOrigin(request);
    const id = await resolveId(context);

    const deleted = deleteConversation(id);
    if (!deleted) {
      throw new ApiError(404, "NOT_FOUND", "Conversation introuvable.");
    }
    return new Response(null, { status: 204, headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error, "api/conversations/[id]");
  }
}
