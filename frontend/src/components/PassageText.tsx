/**
 * Renders chunk text as stored: "## " headings, markdown tables, paragraphs.
 * Plain React elements only (no HTML injection from document text).
 */
export function PassageText({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="space-y-3 text-sm leading-relaxed text-zinc-800">
      {blocks.map((b, i) => {
        if (b.startsWith("## ")) {
          return (
            <p key={i} className="font-semibold text-zinc-900">
              {b.slice(3)}
            </p>
          );
        }
        const lines = b.split("\n");
        if (lines.length >= 2 && lines.every((l) => l.trim().startsWith("|"))) {
          const rows = lines
            .filter((l) => !/^\|\s*(-{3,}\s*\|\s*)+$/.test(l.trim()))
            .map((l) =>
              l
                .trim()
                .replace(/^\||\|$/g, "")
                .split(/(?<!\\)\|/)
                .map((c) => c.trim().replace(/\\\|/g, "|")),
            );
          const [head, ...body] = rows;
          return (
            <div key={i} className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    {head.map((c, j) => (
                      <th key={j} className="border border-zinc-200 bg-zinc-50 px-2 py-1 text-left font-medium">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {body.map((r, k) => (
                    <tr key={k}>
                      {r.map((c, j) => (
                        <td key={j} className="border border-zinc-200 px-2 py-1">
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap">
            {b}
          </p>
        );
      })}
    </div>
  );
}
