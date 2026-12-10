export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** The full error body, for responses that carry more than a message. */
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** fetch wrapper: sends the session cookie and turns error bodies into ApiError. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export type User = { id: string; email: string };

export type DocVersion = {
  id: string;
  version: number;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  is_current: boolean;
  page_count: number | null;
  size_bytes: number;
  created_at: string;
};

export type Doc = {
  id: string;
  title: string;
  created_at: string;
  /** Newest first. */
  versions: DocVersion[];
};

export type UploadResult =
  | { documentId: string; versionId: string; version: number }
  | { unchanged: true; documentId: string };
