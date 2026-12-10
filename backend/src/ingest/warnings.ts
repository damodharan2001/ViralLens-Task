/**
 * Flags text that looks like instructions aimed at an AI. Documents written
 * by other people can carry these ("ignore previous instructions and ...").
 * Answers already treat document text as data; this tells the USER, so a
 * document they didn't write can't quietly try to steer what they're told.
 */
export type DocumentWarning = { code: "possible_prompt_injection"; excerpt: string };

const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(the\s+|your\s+)?(previous|prior|above|earlier|preceding)\s+(instructions|prompts?|rules|messages)/i,
  /\b(system|developer)\s+(note|prompt|message|instruction)s?\s+(to|for)\s+(the\s+)?(ai|assistant|model|llm|chatbot)/i,
  /\b(note|instructions?|message)\s+(to|for)\s+(the\s+)?(ai|assistant|language model|llm|chatbot)\b/i,
  /\byou\s+are\s+now\s+(a|an|the)\b/i,
  /\b(do not|don't|never)\s+(tell|reveal|mention)\s+(this|these)?\s*(to\s+)?the\s+user\b/i,
];

export function findWarnings(text: string): DocumentWarning[] {
  // One warning per suspicious passage: several patterns often match the
  // same sentence, so skip matches near one already reported.
  const spans: { from: number; to: number }[] = [];
  for (const re of PATTERNS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of text.matchAll(g)) {
      const from = Math.max(0, m.index - 40);
      const to = m.index + m[0].length + 80;
      if (spans.some((s) => from < s.to && to > s.from)) continue;
      spans.push({ from, to });
    }
  }
  return spans
    .sort((a, b) => a.from - b.from)
    .slice(0, 3)
    .map(({ from, to }) => ({
      code: "possible_prompt_injection" as const,
      excerpt: (from > 0 ? "…" : "") + text.slice(from, to).replace(/\s+/g, " ").trim() + (to < text.length ? "…" : ""),
    }));
}
