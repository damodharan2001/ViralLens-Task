"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type AiSettings, type User } from "@/lib/api";
import { AiSwitch } from "@/components/AiSwitch";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { ChatPanel } from "@/components/ChatPanel";
import { useDocuments } from "@/lib/useDocuments";
import { DeleteAccount } from "@/components/DeleteAccount";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const documents = useDocuments();
  const [ai, setAi] = useState<AiSettings | null>(null);

  useEffect(() => {
    api<{ user: User; ai: AiSettings }>("/api/auth/me")
      .then(({ user, ai }) => {
        setUser(user);
        setAi(ai);
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!user) {
    return <main className="flex min-h-screen items-center justify-center text-zinc-500">Loading…</main>;
  }

  return (
    <main className="flex h-screen flex-col bg-zinc-50">
      <header className="flex items-center justify-between gap-4 border-b border-zinc-200 bg-white px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="whitespace-nowrap font-semibold text-zinc-900">Docs Chat</span>
          {ai && <AiSwitch ai={ai} onChange={setAi} />}
        </div>
        <div className="flex min-w-0 items-center gap-4 whitespace-nowrap text-sm">
          <span className="hidden min-w-0 truncate text-zinc-600 lg:inline" title={user.email}>
            {user.email}
          </span>
          <button onClick={logout} className="font-medium text-zinc-900 underline">
            Sign out
          </button>
          <DeleteAccount />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 border-r lg:w-80 border-zinc-200 bg-white">
          <DocumentsPanel docs={documents.docs} loadError={documents.error} reload={documents.reload} />
        </aside>
        <ChatPanel documents={documents} />
      </div>
    </main>
  );
}
