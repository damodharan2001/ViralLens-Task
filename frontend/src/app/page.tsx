"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type User } from "@/lib/api";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { ChatPanel } from "@/components/ChatPanel";
import { useDocuments } from "@/lib/useDocuments";
import { DeleteAccount } from "@/components/DeleteAccount";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const documents = useDocuments();
  const [aiInfo, setAiInfo] = useState<{ provider: "ollama" | "openai"; chatModel: string } | null>(null);

  useEffect(() => {
    api<{ user: User }>("/api/auth/me")
      .then(({ user }) => setUser(user))
      .catch(() => router.replace("/login"));
    api<{ ai?: { provider: "ollama" | "openai"; chatModel: string } }>("/api/health")
      .then(({ ai }) => setAiInfo(ai ?? null))
      .catch(() => {});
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
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-zinc-900">Docs Chat</span>
          {aiInfo && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs ${
                aiInfo.provider === "openai" ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-800"
              }`}
              title={
                aiInfo.provider === "openai"
                  ? "Answers come from OpenAI: your documents and questions are sent to OpenAI."
                  : "Answers come from an open-source model running on this server: documents stay here."
              }
            >
              {aiInfo.provider === "openai" ? `OpenAI · ${aiInfo.chatModel}` : "Local AI"}
            </span>
          )}
        </div>
        <div className="flex items-center gap-4 text-sm">
          <span className="text-zinc-600">{user.email}</span>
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
