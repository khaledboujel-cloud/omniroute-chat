import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

const blockParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/**
 * Découpe un document Markdown en blocs de premier niveau (paragraphes, blocs
 * de code, tableaux, listes, formules en bloc…) afin que le composant de rendu
 * puisse mémoïser chaque bloc et ne re-rendre que le dernier pendant le
 * streaming d'un long message.
 *
 * Le découpage s'appuie sur l'AST CommonMark / GFM / math et non sur les lignes
 * vides : un bloc de code, une liste lâche ou une formule $$…$$ multi-lignes
 * restent d'un seul tenant. Les définitions de liens de référence ayant une
 * portée globale sur le document, on rend alors le document entier.
 */
export function splitMarkdownBlocks(content: string): string[] {
  if (!content.trim()) return [];

  let tree;
  try {
    tree = blockParser.parse(content);
  } catch {
    // Markdown invalide ou parseur en échec : on laisse react-markdown gérer.
    return [content];
  }

  const blocks: string[] = [];
  for (const node of tree.children) {
    if (node.type === "definition" || node.type === "footnoteDefinition") {
      return [content];
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (typeof start !== "number" || typeof end !== "number") {
      return [content];
    }
    const slice = content.slice(start, end);
    // On conserve la tranche brute (indentation comprise pour les blocs de
    // code indentés) ; on ignore seulement les blocs vides.
    if (slice.trim().length > 0) blocks.push(slice);
  }

  return blocks.length > 0 ? blocks : [content];
}
