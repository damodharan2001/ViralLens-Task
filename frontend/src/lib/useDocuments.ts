"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Doc, type DocVersion } from "@/lib/api";

/** The version answers currently come from, if any. */
export const currentVersion = (d: Doc): DocVersion | undefined => d.versions.find((v) => v.is_current);

/** Searchable right now: has a ready current version that isn't being re-indexed. */
export const isSearchable = (d: Doc) => {
  const v = currentVersion(d);
  return !!v && v.status === "ready" && !v.reindexing;
};

const isBusy = (d: Doc) =>
  d.versions.some((v) => v.status === "processing" || v.reindexing || (v.is_current && v.summary_status === "pending"));

export type DocumentsState = {
  docs: Doc[] | null;
  error: string | null;
  reload: () => Promise<void>;
  /** Documents that just became searchable (cleared with dismissReady). */
  justReady: Doc[];
  dismissReady: () => void;
};

/**
 * One source of truth for the documents list, shared by the documents panel
 * and the chat, so the chat knows whether there's anything to ask about.
 * Polls every 1.5 s while anything is processing.
 */
export function useDocuments(): DocumentsState {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justReady, setJustReady] = useState<Doc[]>([]);
  const searchableBefore = useRef<Set<string> | null>(null);

  const reload = useCallback(async () => {
    try {
      const { documents } = await api<{ documents: Doc[] }>("/api/documents");
      setError(null);
      // Announce documents that became searchable since the last load (not on
      // the first load: those were ready before the page opened).
      const now = new Set(documents.filter(isSearchable).map((d) => d.id));
      if (searchableBefore.current) {
        const fresh = documents.filter((d) => now.has(d.id) && !searchableBefore.current!.has(d.id));
        if (fresh.length) setJustReady((prev) => [...prev.filter((p) => !fresh.some((f) => f.id === p.id)), ...fresh]);
      }
      searchableBefore.current = now;
      setDocs(documents);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load your documents.");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const busy = docs?.some(isBusy) ?? false;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(reload, 1500);
    return () => clearInterval(t);
  }, [busy, reload]);

  // Keep "just ready" documents up to date (e.g. their suggested questions
  // arrive a few seconds after they become searchable).
  const freshJustReady = justReady
    .map((j) => docs?.find((d) => d.id === j.id))
    .filter((d): d is Doc => !!d && isSearchable(d));

  return { docs, error, reload, justReady: freshJustReady, dismissReady: () => setJustReady([]) };
}
