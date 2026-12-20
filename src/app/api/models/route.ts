/**
 * GET /api/models — liste des modèles disponibles via OmniRoute.
 *
 * Le client ne connaît jamais l'URL ni la clé d'OmniRoute : cette route les
 * ajoute côté serveur, normalise la réponse (`{ models, defaultModel }`) et
 * renvoie les erreurs au format habituel. « auto » est toujours proposé en
 * premier, même si OmniRoute ne le liste pas explicitement.
 */
import { connection } from "next/server";
import { errorResponse } from "@/lib/api-error";
import { NO_STORE_HEADERS } from "@/lib/http";
import { getOmniRouteConfig, requestModelList } from "@/lib/omniroute";
import { DEFAULT_MODEL, type ModelInfo, type ModelsResponse } from "@/lib/types";
import { isModelId } from "@/lib/validation";

function modelRank(id: string): number {
  if (id === DEFAULT_MODEL) return 0;
  if (id.startsWith(`${DEFAULT_MODEL}/`)) return 1;
  return 2;
}

export async function GET() {
  try {
    // Route dynamique : lit la configuration et interroge OmniRoute à chaque appel.
    await connection();
    const config = getOmniRouteConfig();
    const upstreamModels = await requestModelList(config);

    const models: ModelInfo[] = [];
    const seen = new Set<string>();
    const add = (model: ModelInfo) => {
      if (!isModelId(model.id) || seen.has(model.id)) return;
      seen.add(model.id);
      models.push(model);
    };

    add({ id: DEFAULT_MODEL, ownedBy: "omniroute" });
    for (const model of upstreamModels) add(model);

    models.sort((a, b) => {
      const rankDifference = modelRank(a.id) - modelRank(b.id);
      if (rankDifference !== 0) return rankDifference;
      return a.id.localeCompare(b.id, "fr", { sensitivity: "base" });
    });

    const body: ModelsResponse = { models, defaultModel: DEFAULT_MODEL };
    return Response.json(body, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return errorResponse(error, "api/models");
  }
}
