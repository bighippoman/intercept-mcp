/** Exact source spans. Structure is metadata; source text is never reconstructed. */
export interface StructuredSpan {
  start: number;
  end: number;
  headingPath: string[];
  kind: "paragraph" | "code" | "table" | "list";
  truncated: boolean;
}

export function documentSpans(
  content: string,
  maxSize: number,
): StructuredSpan[] {
  const lines = [...content.matchAll(/.*(?:\n|$)/g)].filter(
    (m) => m[0].length > 0,
  );
  const spans: StructuredSpan[] = [];
  const headings: string[] = [];
  let i = 0,
    pendingHeading: number | undefined;
  const at = (n: number) => lines[n]?.index ?? content.length;
  const line = (n: number) => lines[n]?.[0].replace(/\r?\n$/, "") ?? "";
  while (i < lines.length) {
    if (!line(i).trim()) {
      i++;
      continue;
    }
    const heading = line(i).match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      headings.length = heading[1].length - 1;
      headings.push(heading[2]);
      pendingHeading ??= at(i);
      i++;
      continue;
    }
    const start = pendingHeading ?? at(i);
    pendingHeading = undefined;
    let kind: StructuredSpan["kind"] = "paragraph";
    const fence = line(i).match(/^ {0,3}(`{3,}|~{3,})/);
    const table =
      line(i).includes("|") && /^\s*\|?\s*:?-{3,}:?\s*\|/.test(line(i + 1));
    if (fence) {
      kind = "code";
      const close = new RegExp(
        `^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`,
      );
      i++;
      while (i < lines.length && !close.test(line(i))) i++;
      if (i < lines.length) i++;
    } else if (table) {
      kind = "table";
      i += 2;
      while (i < lines.length && line(i).trim() && line(i).includes("|")) i++;
    } else {
      if (/^\s*(?:[-*+]\s|\d+[.)]\s)/.test(line(i))) kind = "list";
      i++;
      while (
        i < lines.length &&
        line(i).trim() &&
        !/^ {0,3}(?:#{1,6}\s|`{3,}|~{3,})/.test(line(i))
      )
        i++;
    }
    const end = at(i),
      path = headings.filter(Boolean);
    if (end - start <= maxSize)
      spans.push({
        start,
        end,
        headingPath: [...path],
        kind,
        truncated: false,
      });
    else {
      for (let offset = start; offset < end;) {
        let stop = Math.min(offset + maxSize, end);
        if (stop < end) {
          const boundary = content.lastIndexOf("\n", stop);
          if (boundary > offset + maxSize / 2) stop = boundary;
        }
        spans.push({
          start: offset,
          end: stop,
          headingPath: [...path],
          kind,
          truncated: true,
        });
        offset =
          stop === end
            ? end
            : Math.max(
                offset + 1,
                stop - Math.min(100, Math.floor(maxSize / 5)),
              );
      }
    }
  }
  return spans;
}
