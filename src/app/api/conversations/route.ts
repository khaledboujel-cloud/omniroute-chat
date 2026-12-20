/**
 * GET /api/conversations — liste l'historique, du plus récent au plus ancien.
 * Paramètre optionnel `?q=` : filtre sur le titre ou le contenu des messages.
 */
import { errorResponse } from "@/lib/api-error";
import { listConversations } from "@/lib/db/conversations";
import { NO_STORE_HEADERS } from "@/lib/http";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const query = (searchParams.get("q") ?? "").trim().slice(0, 200);
    const conversations = listConversations(query);
    return Response.json({ conversations }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error, "api/conversations");
  }
}
