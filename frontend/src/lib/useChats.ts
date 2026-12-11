"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type ChatMessage, type Conversation } from "@/lib/api";

export type ChatsState = {
  conversations: Conversation[];
  activeId: string | null;
  messages: ChatMessage[];
  loadError: string | null;
  setActiveId: (id: string | null) => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  reload: () => Promise<Conversation[]>;
  open: (id: string) => Promise<void>;
  newChat: () => void;
};

/** Chat history, shared by the sidebar list and the chat panel. */
export function useChats(): ChatsState {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const { conversations } = await api<{ conversations: Conversation[] }>("/api/conversations");
    setConversations(conversations);
    return conversations;
  }, []);

  const open = useCallback(async (id: string) => {
    setActiveId(id);
    setLoadError(null);
    try {
      const { messages } = await api<{ messages: ChatMessage[] }>(`/api/conversations/${id}`);
      setMessages(messages);
    } catch {
      setLoadError("Couldn't open this chat.");
    }
  }, []);

  const newChat = useCallback(() => {
    setActiveId(null);
    setMessages([]);
    setLoadError(null);
  }, []);

  useEffect(() => {
    reload()
      .then((cs) => (cs[0] ? open(cs[0].id) : undefined))
      .catch(() => setLoadError("Couldn't load your chats."));
  }, [reload, open]);

  return { conversations, activeId, messages, loadError, setActiveId, setMessages, reload, open, newChat };
}
