import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "OmniRoute Chat — Chat IA gratuit",
  description:
    "Chat IA en streaming propulsé par OmniRoute : les meilleurs modèles gratuits, un seul endpoint sécurisé.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#101013" },
  ],
};

/**
 * Script inline exécuté avant le premier rendu : applique le thème enregistré
 * dans localStorage (sinon la préférence système) sur <html> pour éviter tout
 * flash de thème clair chez les utilisateurs en thème sombre.
 */
const THEME_INIT_SCRIPT = `(function(){try{var raw=localStorage.getItem("omniroute-chat:settings");var pref=raw?JSON.parse(raw).theme:null;if(pref!=="light"&&pref!=="dark"&&pref!=="system")pref="system";var dark=pref==="dark"||(pref==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var theme=dark?"dark":"light";document.documentElement.dataset.theme=theme;document.documentElement.style.colorScheme=theme;}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="h-full overflow-hidden bg-background text-foreground">
        {children}
      </body>
    </html>
  );
}
