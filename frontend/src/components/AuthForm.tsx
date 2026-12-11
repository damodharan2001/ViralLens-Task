"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError, type User } from "@/lib/api";
import { IconLayers, IconQuote, IconShield, IconWarning, LogoMark, Spinner } from "./Icons";

type Mode = "login" | "signup";

const copy = {
  login: {
    title: "Sign in to Docs Chat",
    button: "Sign in",
    switchText: "No account yet?",
    switchLink: "Create one",
    switchHref: "/signup",
  },
  signup: {
    title: "Create your account",
    button: "Create account",
    switchText: "Already have an account?",
    switchLink: "Sign in",
    switchHref: "/login",
  },
} as const;

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = copy[mode];

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api<{ user: User }>(`/api/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      router.replace("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen bg-white lg:grid-cols-[1fr_1fr]">
      <BrandPanel />
      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm animate-fade-up">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <LogoMark className="h-8 w-8" />
            <span className="text-base font-semibold tracking-tight text-stone-900">Docs Chat</span>
          </div>
          <h1 className="font-serif text-3xl text-stone-900">{c.title}</h1>
          <p className="mt-1.5 text-sm text-stone-500">
            {mode === "login" ? "Welcome back. Sign in to your documents." : "Free, private, and ready in a minute."}
          </p>

          <form onSubmit={onSubmit} className="mt-8 space-y-5">
            <Field label="Email">
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className={INPUT}
              />
            </Field>
            <Field label="Password" hint={mode === "signup" ? "At least 8 characters." : undefined}>
              <input
                type="password"
                required
                minLength={8}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT}
              />
            </Field>

            {error && (
              <p role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
                <IconWarning className="mt-0.5 h-4 w-4 shrink-0" />
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-stone-900 text-sm font-medium text-white transition hover:bg-stone-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900 disabled:opacity-60"
            >
              {busy && <Spinner />}
              {busy ? "Please wait…" : c.button}
            </button>
          </form>

          <p className="mt-8 text-sm text-stone-500">
            {c.switchText}{" "}
            <Link href={c.switchHref} className="font-medium text-stone-900 underline decoration-stone-300 underline-offset-2 hover:decoration-stone-900">
              {c.switchLink}
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}

const INPUT =
  "block h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-stone-500 focus:ring-4 focus:ring-stone-400/20";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-stone-700">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs text-stone-500">{hint}</span>}
    </label>
  );
}

const FEATURES = [
  { icon: IconQuote, title: "Answers with sources", text: "Every answer links to the exact passage it came from. No source, no answer." },
  { icon: IconShield, title: "Private by default", text: "Only you can see your documents. Nothing leaves this server unless you switch to OpenAI." },
  { icon: IconLayers, title: "Always the latest version", text: "Upload a new version and answers switch to it. Old text is deleted." },
];

function BrandPanel() {
  return (
    <aside className="hidden border-r border-stone-200/70 bg-sidebar px-14 py-12 lg:flex lg:flex-col">
      <div className="flex items-center gap-2.5">
        <LogoMark className="h-7 w-7" />
        <span className="text-[15px] font-semibold text-stone-800">Docs Chat</span>
      </div>
      <div className="my-auto max-w-md py-12">
        <h2 className="font-serif text-[40px] leading-[1.15] text-stone-900">
          Ask your documents.
          <br />
          <span className="text-stone-500">Get answers you can check.</span>
        </h2>
        <ul className="mt-12 space-y-7">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <li key={title} className="flex gap-4">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-stone-300 bg-white text-stone-600">
                <Icon className="h-4 w-4" />
              </span>
              <div>
                <p className="text-sm font-medium text-stone-900">{title}</p>
                <p className="mt-0.5 text-sm leading-6 text-stone-500">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-stone-400">PDF, Word, text and Markdown · Tables included</p>
    </aside>
  );
}
