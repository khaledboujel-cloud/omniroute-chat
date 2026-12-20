"use client";

/**
 * Markdown — rendu complet des messages assistant (composant sans état métier).
 *
 * Chaîne : remark (GFM + math) → rehype (KaTeX + coloration highlight.js) →
 * react-markdown (aucun HTML brut : il est échappé, jamais injecté).
 *
 * Performances de streaming :
 * - le document est découpé en blocs de premier niveau par AST ;
 * - chaque bloc est mémoïsé (`React.memo`), donc pendant le streaming seul le
 *   dernier bloc (celui qui grandit) est re-analysé et re-rendu ;
 * - seules les langues réellement utiles sont enregistrées dans highlight.js,
 *   et la détection automatique est désactivée (`detect: false`).
 */
import {
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type UrlTransform,
} from "react-markdown";
import "katex/dist/katex.min.css";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import type { LanguageFn } from "highlight.js";

// Langages enregistrés à la demande (pas le bundle complet de highlight.js).
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import { splitMarkdownBlocks } from "@/lib/markdown-blocks";
import { CheckIcon, CloseIcon, CopyIcon } from "./icons";

const HIGHLIGHT_LANGUAGES: Record<string, LanguageFn> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  plaintext,
  powershell,
  python,
  ruby,
  rust,
  scss,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};

const REMARK_PLUGINS: PluggableList = [remarkGfm, [remarkMath, { singleDollarTextMath: true }]];

const REHYPE_PLUGINS: PluggableList = [
  [
    rehypeKatex,
    {
      // LaTeX invalide ou exotique ne doit jamais casser le rendu du message.
      throwOnError: false,
      strict: "ignore",
      output: "htmlAndMathml",
      // `trust` reste à false : pas de \htmlClass, \href arbitraire, etc.
    },
  ],
  [
    rehypeHighlight,
    {
      detect: false,
      ignoreMissing: true,
      plainText: ["txt", "text", "plain", "plaintext"],
      languages: HIGHLIGHT_LANGUAGES,
    },
  ],
];

/** N'accepte que les URL que react-markdown considère déjà sûres (pas de javascript:). */
const SAFE_URL: UrlTransform = defaultUrlTransform;

const LANGUAGE_LABELS: Record<string, string> = {
  bash: "Bash",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  diff: "Diff",
  dockerfile: "Dockerfile",
  go: "Go",
  html: "HTML",
  ini: "INI",
  java: "Java",
  javascript: "JavaScript",
  js: "JavaScript",
  json: "JSON",
  jsx: "JSX",
  kotlin: "Kotlin",
  markdown: "Markdown",
  md: "Markdown",
  php: "PHP",
  plaintext: "Texte",
  powershell: "PowerShell",
  py: "Python",
  python: "Python",
  rb: "Ruby",
  ruby: "Ruby",
  rs: "Rust",
  rust: "Rust",
  scss: "SCSS",
  sh: "Bash",
  shell: "Shell",
  sql: "SQL",
  swift: "Swift",
  ts: "TypeScript",
  tsx: "TSX",
  typescript: "TypeScript",
  txt: "Texte",
  xml: "XML",
  yaml: "YAML",
  yml: "YAML",
  zsh: "Zsh",
};

function languageLabel(language: string): string {
  if (!language) return "Code";
  return LANGUAGE_LABELS[language] ?? language.toUpperCase();
}

/** Texte brut d'un arbre React (pour alimenter le presse-papiers). */
function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return "";
}

/** Copie avec repli pour les contextes non sécurisés (http, anciens navigateurs). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // On tente le repli ci-dessous.
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

type CopyStatus = "idle" | "copied" | "failed";

function CodeBlock({
  code,
  language,
  highlighted,
}: {
  code: string;
  language: string;
  highlighted: ReactNode;
}) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  async function handleCopy() {
    const ok = await copyText(code);
    setStatus(ok ? "copied" : "failed");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setStatus("idle"), 2000);
  }

  const label = languageLabel(language);
  const buttonText = status === "copied" ? "Copié" : status === "failed" ? "Échec" : "Copier";

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-block-lang">{label}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={status === "copied" ? "Code copié" : `Copier le code ${label}`}
          className={`code-copy-btn${status === "copied" ? " is-copied" : ""}`}
        >
          {status === "copied" ? (
            <CheckIcon className="size-3.5" />
          ) : status === "failed" ? (
            <CloseIcon className="size-3.5" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
          <span aria-hidden="true">{buttonText}</span>
        </button>
        <span role="status" aria-live="polite" className="sr-only">
          {status === "copied"
            ? "Code copié dans le presse-papiers."
            : status === "failed"
              ? "Échec de la copie dans le presse-papiers."
              : ""}
        </span>
      </div>
      <pre tabIndex={0}>
        <code className={language ? `hljs language-${language}` : "hljs"}>{highlighted}</code>
      </pre>
    </div>
  );
}

function PreBlock({ children }: { children?: ReactNode }) {
  if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
    const className = children.props.className ?? "";
    const match = /language-([\w+#.-]+)/.exec(className);
    const code = extractText(children.props.children).replace(/\n$/, "");
    return (
      <CodeBlock
        code={code}
        language={match?.[1]?.toLowerCase() ?? ""}
        highlighted={children.props.children}
      />
    );
  }
  return <pre>{children}</pre>;
}

const COMPONENTS: Components = {
  pre: ({ children }) => <PreBlock>{children}</PreBlock>,

  a: ({ href, children, title }) => {
    const external = typeof href === "string" && /^https?:\/\//i.test(href);
    return (
      <a
        href={href}
        title={title}
        {...(external ? { target: "_blank", rel: "noopener noreferrer nofollow" } : {})}
      >
        {children}
      </a>
    );
  },

  table: ({ children }) => (
    <div className="md-table-wrap" role="region" aria-label="Tableau" tabIndex={0}>
      <table>{children}</table>
    </div>
  ),

  img: ({ alt, src, title }) => (
    // eslint-disable-next-line @next/next/no-img-element -- image distante Markdown, dimensions inconnues
    <img
      alt={alt ?? ""}
      src={src}
      title={title}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  ),

  // Cases à cocher GFM : en lecture seule, jamais interactives.
  input: ({ type, checked, disabled }) =>
    type === "checkbox" ? (
      <input type="checkbox" checked={checked} disabled={disabled} readOnly tabIndex={-1} />
    ) : null,
};

const MarkdownBlock = memo(function MarkdownBlock({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={COMPONENTS}
      urlTransform={SAFE_URL}
    >
      {source}
    </ReactMarkdown>
  );
});

function MarkdownImpl({ content }: { content: string }) {
  const blocks = useMemo(() => splitMarkdownBlocks(content), [content]);
  return (
    <div className="markdown break-words text-[15px] leading-relaxed text-foreground">
      {blocks.map((block, index) => (
        <MarkdownBlock key={index} source={block} />
      ))}
    </div>
  );
}

/** Point d'entrée public : mémoïsé pour éviter tout re-rendu inutile. */
export const Markdown = memo(MarkdownImpl);
