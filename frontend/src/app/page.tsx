"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type AiSettings, type User } from "@/lib/api";
import { AiSwitch } from "@/components/AiSwitch";
import { ChatPanel } from "@/components/ChatPanel";
import { Sidebar } from "@/components/Sidebar";
import { IconMenu, LogoMark, Spinner } from "@/components/Icons";
import { useChats } from "@/lib/useChats";
import { useDocuments } from "@/lib/useDocuments";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const documents = useDocuments();
  const chats = useChats();

  useEffect(() => {
    api<{ user: User; ai: AiSettings }>("/api/auth/me")
      .then(({ user, ai }) => {
        setUser(user);
        setAi(ai);
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center gap-3 text-sm text-stone-500">
        <Spinner /> Loading your documents…
      </main>
    );
  }

  const title = chats.conversations.find((c) => c.id === chats.activeId)?.title ?? "New chat";

  return (
    <div className="flex h-screen overflow-hidden bg-stone-50">
      <Sidebar
        user={user}
        documents={documents}
        chats={chats}
        open={navOpen}
        onClose={() => setNavOpen(false)}
      />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-stone-200 bg-white/80 px-4 backdrop-blur sm:px-6">
          <button
            onClick={() => setNavOpen(true)}
            className="-ml-1 rounded-md p-1.5 text-stone-600 hover:bg-stone-100 lg:hidden"
            aria-label="Open documents and chats"
          >
            <IconMenu className="h-5 w-5" />
          </button>
          <LogoMark className="h-6 w-6 lg:hidden" />
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-stone-900" title={title}>
            {title}
          </h1>
          {ai && <AiSwitch ai={ai} onChange={setAi} />}
        </header>
        <ChatPanel documents={documents} chats={chats} />
      </main>
    </div>
  );
}
