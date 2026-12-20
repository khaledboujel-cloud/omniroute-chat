import { Chat } from "@/components/Chat";

/**
 * Page unique de l'application : le composant client <Chat /> gère l'état de
 * la conversation et parle uniquement à notre route serveur /api/chat.
 */
export default function Home() {
  return <Chat />;
}
