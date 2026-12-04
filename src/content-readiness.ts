/** Check the extracted body before caching or returning a rendering result. */
export function contentReadinessProblem(text: string, expectedText?: string, mediaType?: string): string | null {
  const isPage = !mediaType || /^(?:text\/(?:html|(?:x-)?markdown)|application\/xhtml\+xml)(?:;|$)/i.test(mediaType);
  // A renderer may prefix the document with the requested URL and its own title.
  const body = isPage && /^(?:Title|URL Source):/i.test(text) && /\nMarkdown Content:\s*\n/i.test(text)
    ? text.slice(text.search(/\nMarkdown Content:\s*\n/i) + '\nMarkdown Content:'.length) : text;
  if (expectedText) {
    const visible = isPage ? body.replace(/\]\([^\n)]*\)/g, ']') : body;
    const normalize = (value: string) => value.replace(/\s+/gu, ' ').trim().toLowerCase();
    if (!normalize(visible).includes(normalize(expectedText))) return 'Expected text was absent from the retrieved document';
  }
  if (!isPage || body.length > 3_000 || !/loading|please wait/i.test(body)) return null;
  // A short page ending in a standalone loading indicator is unfinished. Code
  // examples and loading messages followed by substantial content are normal.
  const lines = body.replace(/```[\s\S]*?(?:```|$)/g, '').trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const indicator = /^(?:loading(?:\s+[\p{L}\p{N} -]{1,60})?\s*(?:\.{3}|…)|loading(?:\s+(?:data|records|results|content))?|please wait(?:\.{3}|…))$/iu;
  const lastSentence = lines.at(-1)?.split(/(?<=[.!?])\s+/u).at(-1) ?? '';
  if (indicator.test(lastSentence)) return 'The page still shows a loading indicator';
  return null;
}
