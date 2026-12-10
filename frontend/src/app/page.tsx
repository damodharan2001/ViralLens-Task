"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type User } from "@/lib/api";
import { DocumentsPanel } from "@/components/DocumentsPanel";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    api<{ user: User }>("/api/auth/me")
      .then(({ user }) => setUser(user))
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
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-6 py-3">
        <span className="font-semibold text-zinc-900">Docs Chat</span>
        <div className="flex items-center gap-4 text-sm">
          <span className="text-zinc-600">{user.email}</span>
          <button onClick={logout} className="font-medium text-zinc-900 underline">
            Sign out
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-80 shrink-0 border-r border-zinc-200 bg-white">
          <DocumentsPanel />
        </aside>
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-zinc-500">
          Chat comes next.
        </div>
      </div>
    </main>
  );
}
