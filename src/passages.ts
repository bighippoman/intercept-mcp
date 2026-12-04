import { documentSpans, type StructuredSpan } from "./document-structure.js";

export interface CitablePassage {
  text: string;
  heading: string;
  startIndex: number;
  endIndex: number;
  citationUrl: string;
  headingPath?: string[];
  kind?: StructuredSpan["kind"];
  truncated?: boolean;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "by", "can", "could",
  "did", "do", "does", "for", "from", "how", "i", "in", "is", "it", "its",
  "me", "my", "of", "on", "or", "our", "please", "should", "tell", "than",
  "that", "the", "their", "them", "there", "these", "they", "this", "those",
  "to", "us", "was", "we", "were", "what", "when", "where", "which", "who",
  "why", "will", "with", "would", "you", "your",
]);
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const termForm = (word: string) => word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;

function citationUrl(url: string, text: string): string {
  const quote = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#+\s+/gm, "").replace(/[*`_\[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return `${url.split("#")[0]}#:~:text=${encodeURIComponent(quote)}`;
}

/** Rank bounded, non-overlapping verbatim excerpts. Offsets address the original document. */
export function relevantPassages(content: string, query: string, url: string, limit = 3, maxCharacters = 6000): CitablePassage[] {
  const technical = /\bfor\s+(?:loops?|statements?|comprehensions?)\b/i.test(query);
  const howWorks = /^\s*how\b[\s\S]*\bworks?\s*[?!.]*\s*$/i.test(query);
  const terms = [...new Set(words(query).filter((word) => (technical && word === "for" || !STOP_WORDS.has(word)) && !(howWorks && /^(work|works)$/.test(word))).map(termForm))];
  const budget = Math.max(0, Math.floor(Number.isFinite(maxCharacters) ? maxCharacters : 6000));
  if (!terms.length || !budget || limit <= 0) return [];
  const size = Math.min(1200, budget);
  const candidates: Array<CitablePassage & { score: number; vocabulary: Set<string> }> = [];
  const spans = documentSpans(content, size);
  for (const span of spans) {
    const window = content.slice(span.start, span.end), text = window.trim();
    const textStart = span.start + window.length - window.trimStart().length;
    const heading = span.headingPath.at(-1) ?? url;
    const vocabulary = new Set(words(text).map(termForm));
    const headingWords = new Set(words(span.headingPath.join(" ")).map(termForm));
    const matches = terms.filter((term) => vocabulary.has(term));
    if (text && matches.length) {
      // Require body evidence; headings provide context but cannot create a match alone.
      const score = matches.length + terms.filter((term) => headingWords.has(term)).length
        + matches.length / Math.sqrt(Math.max(vocabulary.size, 1));
      candidates.push({ text, heading, headingPath: span.headingPath, kind: span.kind, truncated: span.truncated,
        startIndex: textStart, endIndex: textStart + text.length, citationUrl: citationUrl(url, text), score, vocabulary });
    }
  }

  const selected: typeof candidates = [];
  let remaining = budget;
  for (const candidate of candidates.sort((a, b) => b.score - a.score || a.startIndex - b.startIndex)) {
    if (selected.length >= limit || remaining <= 0) break;
    if (selected.some((prior) => candidate.startIndex < prior.endIndex && candidate.endIndex > prior.startIndex)) continue;
    if (selected.some((prior) => {
      const shared = [...candidate.vocabulary].filter((word) => prior.vocabulary.has(word)).length;
      return shared / Math.max(1, candidate.vocabulary.size + prior.vocabulary.size - shared) > 0.9;
    })) continue;
    const text = candidate.text.slice(0, remaining).trimEnd();
    if (!text) continue;
    selected.push({ ...candidate, text, truncated: candidate.truncated || text.length < candidate.text.length, endIndex: candidate.startIndex + text.length, citationUrl: citationUrl(url, text) });
    remaining -= text.length;
  }
  return selected.map(({ score, vocabulary, ...passage }) => passage);
}
