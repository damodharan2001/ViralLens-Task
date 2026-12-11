"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, type User } from "@/lib/api";
import type { ChatsState } from "@/lib/useChats";
import type { DocumentsState } from "@/lib/useDocuments";
import { DeleteAccount } from "./DeleteAccount";
import { DocumentsPanel } from "./DocumentsPanel";
import { IconChat, IconLogout, IconPlus, IconTrash, IconX, LogoMark } from "./Icons";

/**
 * Left column: documents, chat history, account. A fixed column on wide
 * screens; a slide-over drawer below the lg breakpoint.
 */
export function Sidebar({
  user,
  documents,
  chats,
  open,
  onClose,
}: {
  user: User;
  documents: DocumentsState;
  chats: ChatsState;
  open: boolean;
  onClose(): void;
}) {
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-stone-950/30 backdrop-blur-[1px] lg:hidden" onClick={onClose} />}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[88vw] flex-col border-r border-stone-200/70 bg-sidebar transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
      >
        <div className="flex h-14 shrink-0 items-center gap-2.5 px-4">
          <LogoMark className="h-6 w-6" />
          <span className="flex-1 text-sm font-semibold text-stone-800">Docs Chat</span>
          <button onClick={onClose} className="rounded-md p-1 text-stone-500 hover:bg-stone-100 lg:hidden" aria-label="Close">
            <IconX className="h-5 w-5" />
          </button>
        </div>

        <div className="px-3 pb-2">
          <button
            onClick={() => {
              chats.newChat();
              onClose();
            }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-stone-600 transition hover:bg-stone-200/60 hover:text-stone-900"
          >
            <IconPlus className="h-4 w-4" /> New chat
          </button>
        </div>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <DocumentsPanel docs={documents.docs} loadError={documents.error} reload={documents.reload} />
          <ChatList chats={chats} onPicked={onClose} />
        </div>

        <AccountMenu user={user} />
      </aside>
    </>
  );
}

function ChatList({ chats, onPicked }: { chats: ChatsState; onPicked(): void }) {
  const [error, setError] = useState<string | null>(null);
  if (!chats.conversations.length) return null;

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/api/conversations/${id}`, { method: "DELETE" });
      if (chats.activeId === id) chats.newChat();
      await chats.reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't delete the chat.");
    }
  }

  return (
    <section className="px-3 pb-4 pt-2">
      <h2 className="px-2 pb-1 text-xs font-medium text-stone-500">Chats</h2>
      <ul className="space-y-0.5">
        {chats.conversations.map((c) => {
          const active = c.id === chats.activeId;
          return (
            <li key={c.id} className="group relative">
              <button
                onClick={() => {
                  void chats.open(c.id);
                  onPicked();
                }}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1 pr-8 text-left text-sm transition ${
                  active ? "bg-stone-200/70 font-medium text-stone-900" : "text-stone-600 hover:bg-stone-200/50"
                }`}
                aria-current={active ? "true" : undefined}
              >
                <IconChat className={`h-4 w-4 shrink-0 ${active ? "text-stone-500" : "text-stone-400"}`} />
                <span className="truncate">{c.title}</span>
              </button>
              <button
                onClick={() => void remove(c.id)}
                className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-stone-400 opacity-0 transition hover:bg-stone-300/60 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
                aria-label={`Delete chat ${c.title}`}
                title="Delete chat"
              >
                <IconTrash className="h-3.5 w-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 px-2 text-xs text-red-600">{error}</p>}
    </section>
  );
}

function AccountMenu({ user }: { user: User }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  return (
    <div className="relative shrink-0 border-t border-stone-200/70 p-2">
      {open && (
        <div className="absolute inset-x-3 bottom-full mb-2 overflow-hidden rounded-lg border border-stone-200 bg-white py-1 shadow-lg animate-fade-up">
          <button onClick={logout} className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-stone-700 hover:bg-stone-50">
            <IconLogout className="h-4 w-4 text-stone-400" /> Sign out
          </button>
          <DeleteAccount />
        </div>
      )}
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition hover:bg-stone-200/60"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-stone-700 text-xs font-semibold uppercase text-white">
          {user.email[0]}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-stone-800">{user.email}</span>
          <span className="block text-xs text-stone-500">Account</span>
        </span>
      </button>
    </div>
  );
}
