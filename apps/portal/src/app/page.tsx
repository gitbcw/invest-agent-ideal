import { getCurrentSession } from "@/lib/auth";
import ChatPage from "./chat/page";
import LoginPage from "./login/page";

export default async function HomePage() {
  const session = await getCurrentSession();
  return session ? <ChatPage /> : <LoginPage />;
}
