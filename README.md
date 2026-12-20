# OmniRoute Chat

Chat IA en français, en streaming, propulsé par [OmniRoute](https://github.com/cheaper-inference/OmniRoute) :
une passerelle open source (MIT) qui regroupe les offres gratuites de dizaines de fournisseurs d'IA
derrière un seul endpoint compatible OpenAI, avec routage intelligent et bascule automatique en cas de quota épuisé.

> **État du projet — passe 4** : chat en streaming SSE avec bouton « Arrêter la génération », historique
> des conversations persisté en SQLite (barre latérale rétractable : création, renommage, suppression,
> recherche, titre généré par l'IA), rendu Markdown complet avec coloration, bouton « Copier » et
> formules LaTeX, sélecteur de modèles OmniRoute, réglages du chat (prompt système et presets,
> température, longueur maximale) et choix du thème clair/sombre/système, proxy serveur sécurisé.
> Les actions sur les messages, l'upload, l'export, le rate limiting et Docker arrivent dans les
> passes suivantes (voir [PLAN.md](PLAN.md)).

## Fonctionnalités disponibles

- 💬 **Chat en streaming** : les tokens s'affichent en temps réel, bouton **« Arrêter la génération »**.
  Le texte déjà reçu est conservé même si l'on arrête en cours de route.
- 🗂️ **Historique des conversations** (SQLite) :
  - barre latérale rétractable sur ordinateur, tiroir sur mobile ;
  - **Nouvelle conversation** (elle est créée à l'envoi du premier message) ;
  - **renommage** en place (validation : 1 à 80 caractères) et **suppression** avec confirmation ;
  - **recherche** instantanée sur les titres et le contenu des messages ;
  - **titre généré automatiquement par l'IA** à partir du premier message, avec repli immédiat
    (titre dérivé du message) si OmniRoute est indisponible ou trop lent — la génération du titre ne
    bloque jamais l'affichage de la réponse ;
  - la conversation ouverte est conservée dans l'URL (`?c=<id>`) : un rechargement la restaure.
- 📝 **Rendu Markdown complet** des réponses : titres, listes, tableaux, citations, liens sûrs,
  blocs de code colorés (langage affiché + bouton **Copier** avec confirmation accessible), et
  mathématiques LaTeX en ligne (`$…$`) et en bloc (`$$…$$`) via KaTeX — lisible en thème clair comme
  sombre, y compris sur mobile. Le streaming reste fluide : le rendu ne casse pas sur un Markdown
  incomplet (bloc de code ou formule non fermés) et les blocs déjà terminés ne sont pas re-rendus.
- 🔐 **Clé API OmniRoute exclusivement côté serveur** : le navigateur n'appelle que nos routes API.
- 🧭 **Sélecteur de modèles** : liste réelle des modèles exposés par OmniRoute (`auto` en tête,
  variantes `auto/*`, modèles des fournisseurs), chargée à l'ouverture des réglages avec message
  d'erreur et bouton « Réessayer » si OmniRoute est indisponible. `auto` reste le choix par défaut.
- 🎛️ **Réglages du chat** (bouton modèle de l'en-tête ou `Ctrl/Cmd+,`) : prompt système libre avec
  presets (réponse directe, pédagogique, développeur, rédacteur, traducteur), température (0 à 2),
  longueur maximale de réponse optionnelle (1 à 32 768 tokens), thème clair / sombre / système.
  Les réglages sont enregistrés dans le navigateur et validés côté serveur à chaque envoi ; le
  prompt système n'est pas pollué dans l'historique de la conversation.
- 🌓 **Thème clair, sombre ou système** appliqué avant le premier rendu (pas de flash), y compris
  pour les blocs de code et les formules LaTeX.
- ⌨️ **Raccourcis clavier** : `Ctrl/Cmd+,` ouvre les réglages, `Ctrl/Cmd+K` place le focus sur la
  recherche de l'historique, `Échap` ferme les réglages et le tiroir mobile.
- ⚠️ Messages d'erreur clairs : OmniRoute injoignable, quota épuisé (429), aucun fournisseur éligible (503)…
- ⌨️ `Entrée` envoie, `Maj+Entrée` ajoute une ligne ; zone de saisie auto-extensible, auto-scroll intelligent.
- 📱 Interface responsive, accessible au clavier et aux lecteurs d'écran.

## Prérequis

- Node.js 20.9 ou plus récent (testé avec Node 24) et npm.
- OmniRoute installé et démarré (localement ou sur un serveur).

## 1. Installer et démarrer OmniRoute

```bash
npm install -g omniroute
omniroute
```

OmniRoute démarre sur [http://localhost:20128](http://localhost:20128) (dashboard) et expose son API
compatible OpenAI sur `http://localhost:20128/v1`.

## 2. Connecter un fournisseur gratuit et créer une clé

1. Ouvrez le dashboard : [http://localhost:20128](http://localhost:20128).
2. Allez dans **Providers** et connectez un fournisseur dont l'offre gratuite vous convient
   (clé API du fournisseur ou connexion de compte). OmniRoute basculera automatiquement de l'un à
   l'autre quand un quota est atteint.
3. Allez dans **API Keys** (ou **Endpoints**) et créez une clé API OmniRoute. Copiez-la : elle ne
   sera plus affichée en entier.

Vérification rapide en ligne de commande (remplacez `VOTRE_CLE`) :

```bash
curl http://localhost:20128/v1/models -H "Authorization: Bearer VOTRE_CLE"
```

## 3. Configurer le site

```bash
cp .env.example .env.local
```

Éditez ensuite `.env.local` :

| Variable | Rôle | Exemple |
| --- | --- | --- |
| `OMNIROUTE_BASE_URL` | URL de base de l'API OmniRoute, terminée par `/v1` | `http://localhost:20128/v1` |
| `OMNIROUTE_API_KEY` | Clé API créée dans le dashboard OmniRoute | `votre_cle_secrete` |
| `DATABASE_PATH` *(optionnel)* | Fichier SQLite de l'historique | `./data/chat.db` (défaut) |

> ⚠️ Les variables OmniRoute ne doivent **jamais** être préfixées par `NEXT_PUBLIC_` : elles ne sont
> lues que côté serveur, qui ajoute l'en-tête `Authorization` et relaie le flux SSE. `.env.local` est
> ignoré par Git.

## 4. Lancer le site

```bash
npm install
npm run dev
```

Ouvrez [http://localhost:3000](http://localhost:3000).

Pour une exécution en mode production :

```bash
npm run build
npm start
```

Autres commandes : `npm run lint` (ESLint), `npm run typecheck` (TypeScript).

## 5. Historique et base de données

- **Aucune étape manuelle** : au premier lancement, l'application crée `data/chat.db` (dossier `data/`
  ignoré par Git), active le mode WAL et applique les migrations SQL versionnées de `drizzle/`.
- **Migrations** : elles sont générées avec Drizzle Kit et commitées dans `drizzle/`.
  ```bash
  npm run db:generate   # après modification de src/lib/db/schema.ts → nouveau fichier SQL dans drizzle/
  npm run db:migrate    # (optionnel) applique les migrations à la base locale sans démarrer le site
  ```
- **Repartir de zéro** : arrêtez le site puis supprimez `data/chat.db` (et `data/chat.db-wal`,
  `data/chat.db-shm`). La base sera recréée au démarrage suivant.
- **Titres** : le titre de repli est enregistré immédiatement, puis remplacé par le titre IA (modèle
  `auto/fast`, timeout 8 s) sauf si vous l'avez renommé entre-temps. Un échec de génération est
  journalisé côté serveur (`[title] … repli sur le titre dérivé`) sans jamais interrompre le chat.
- **Arrêt en cours de génération** : le texte déjà reçu est enregistré comme message assistant. Les
  réponses vides ne sont jamais enregistrées.

## Dépannage

| Message affiché | Cause probable | Solution |
| --- | --- | --- |
| « Impossible de joindre OmniRoute… » | OmniRoute n'est pas démarré ou l'URL est fausse | Lancez `omniroute`, vérifiez `OMNIROUTE_BASE_URL` (doit finir par `/v1`). |
| « Clé API OmniRoute refusée… » | Clé absente, erronée ou révoquée | Recopiez la clé depuis **API Keys** dans `.env.local`, puis redémarrez le site. |
| « Quota épuisé chez les fournisseurs (429)… » | Toutes les offres gratuites connectées ont atteint leur quota | Réessayez plus tard ou connectez un autre fournisseur dans OmniRoute. |
| « Aucun fournisseur éligible… (503) » | Aucun fournisseur connecté / tous en échec | Vérifiez les fournisseurs connectés dans le dashboard OmniRoute. |
| « Le serveur n'est pas configuré… » | `OMNIROUTE_API_KEY` manquante | Renseignez `.env.local` puis redémarrez le serveur. |
| Le titre reste celui dérivé du premier message | Génération IA du titre en échec ou lente | Consultez les logs du serveur (`[title] …`) ; le chat reste fonctionnel. |
| Erreur au démarrage liée à `better-sqlite3` | Module natif non chargé | Supprimez `node_modules` et relancez `npm install` (des binaires précompilés sont fournis pour Node 20/22/24). |

## Architecture (résumé)

- `src/app/api/chat/route.ts` — envoi d'un message : création de conversation si besoin, persistance du
  message utilisateur, titre IA en parallèle, relais SSE avec accumulation et enregistrement de la
  réponse, événement `title` après `[DONE]`.
- `src/app/api/models/route.ts` — liste des modèles OmniRoute relayée et normalisée (`auto` en tête).
- `src/app/api/conversations/…` — liste + recherche (`GET /api/conversations?q=`), détail, renommage
  (`PATCH`) et suppression (`DELETE`).
- `src/components/SettingsPanel.tsx` + `src/lib/settings.ts` / `use-chat-settings.ts` — réglages du
  chat (modèle, prompt système, température, max tokens, thème) stockés dans le navigateur ;
  `Chat.tsx` reste l'unique propriétaire de l'état métier.
- `src/lib/db/` — schéma Drizzle, ouverture SQLite + migrations automatiques, et toutes les requêtes
  (seule couche qui touche à la base).
- `src/lib/title.ts` — titre de repli, nettoyage du titre IA, génération via OmniRoute.
- `src/lib/omniroute.ts` — configuration secrète, appel amont et traduction des erreurs (401/403, 429, 503, réseau…).
- `src/lib/sse.ts` — parseur SSE incrémental (événements `message` / `title`) et extraction des deltas.
- `src/components/Chat.tsx` — unique conteneur stateful ; `Sidebar.tsx` et `MessageList.tsx` sont présentational.
- `PLAN.md` — architecture détaillée, schéma de base, contrat d'API et feuille de route.

## Déploiement

À venir (dernière passe) : `Dockerfile` et `docker-compose.yml` pour héberger le site **et** OmniRoute
ensemble (avec un volume pour `data/chat.db`), puisqu'OmniRoute doit être joignable par le serveur
Next.js pour que le site fonctionne en ligne.
