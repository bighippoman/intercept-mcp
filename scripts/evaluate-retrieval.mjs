import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { relevantPassages } from "../build/passages.js";
import { runPipeline } from "../build/pipeline.js";
import { ProviderHealth } from "../build/provider-health.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const raw = await readFile(
  resolve(root, "scripts/fixtures/retrieval/corpus.json"),
  "utf8",
);
const corpus = JSON.parse(raw),
  budget = 900;
const output = resolve(process.argv[2] || "retrieval-evaluation.json");
const words = (value) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
// Deliberately simple independent lexical baseline: fixed windows, token overlap,
// no structure or question-specific rules. Both systems receive identical budgets.
function lexical(content, query) {
  const terms = new Set(words(query));
  const windows = [];
  for (let start = 0; start < content.length; start += 300) {
    const text = content.slice(start, start + 300),
      tokens = new Set(words(text));
    const score = [...terms].filter((t) => tokens.has(t)).length;
    if (score)
      windows.push({
        text,
        startIndex: start,
        endIndex: start + text.length,
        score,
      });
  }
  return windows
    .sort((a, b) => b.score - a.score || a.startIndex - b.startIndex)
    .slice(0, 3);
}
function judge(question, document, passages) {
  const evidence = question.evidence;
  const covered = evidence.filter((quote) =>
    passages.some((p) => p.text.includes(quote)),
  ).length;
  const exact = passages.every(
    (p) => document.markdown.slice(p.startIndex, p.endIndex) === p.text,
  );
  const returned = passages.reduce((sum, p) => sum + p.text.length, 0);
  const positive = evidence.length > 0;
  return {
    hit: positive ? covered > 0 : passages.length === 0,
    complete: positive ? covered === evidence.length : passages.length === 0,
    evidence_recall: positive ? covered / evidence.length : null,
    exact_citations: exact,
    budget_compliant: returned <= budget,
    structure_complete: question.kind
      ? passages.some(
          (p) =>
            p.kind === question.kind &&
            !p.truncated &&
            evidence.every((quote) => p.text.includes(quote)),
        )
      : null,
    returned_characters: returned,
    passages: passages.length,
  };
}
const cases = [];
for (const question of corpus.questions) {
  const doc = corpus.documents.find((d) => d.id === question.document);
  for (const quote of question.evidence)
    if (!doc.markdown.includes(quote))
      throw new Error(`Invalid evidence judgment: ${question.id}`);
  const current = relevantPassages(
    doc.markdown,
    question.query,
    `https://fixture.invalid/${doc.id}`,
    3,
    budget,
  );
  cases.push({
    id: question.id,
    split: doc.split,
    category: doc.category,
    baseline: judge(question, doc, lexical(doc.markdown, question.query)),
    current: judge(question, doc, current),
  });
}
function summary(split, engine) {
  const rows = cases
    .filter((c) => !split || c.split === split)
    .map((c) => c[engine]);
  const average = (key) => {
    const eligible = rows.filter((r) => r[key] !== null);
    return eligible.reduce((n, r) => n + Number(r[key]), 0) / eligible.length;
  };
  return {
    questions: rows.length,
    hit_rate: average("hit"),
    complete_evidence_rate: average("complete"),
    evidence_recall: average("evidence_recall"),
    exact_citation_rate: average("exact_citations"),
    budget_compliance: average("budget_compliant"),
    structure_complete_rate:
      engine === "current" ? average("structure_complete") : null,
    mean_returned_characters: average("returned_characters"),
  };
}
// Actual routing functions, synthetic provider timings/outcomes. Cold and warm
// calls use different paths at one host; no session content cache is involved.
const health = new ProviderHealth();
let calls = 0;
const fetchers = [
  {
    name: "markdown-endpoint",
    tier: 1,
    fetch: async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 25));
      return null;
    },
  },
  {
    name: "raw",
    tier: 1,
    fetch: async () => {
      calls++;
      return {
        content: "Useful fixture body",
        source: "raw",
        quality: 0.8,
        timing: 1,
      };
    },
  },
];
const routing = {};
for (const phase of ["cold", "warm"]) {
  calls = 0;
  const start = performance.now();
  const result = await runPipeline(
    `https://routing.invalid/${phase}`,
    fetchers,
    { health, maxProviderAttempts: 2 },
  );
  routing[phase] = {
    source: result.result.source,
    strategy_calls: calls,
    latency_ms: Math.round(performance.now() - start),
  };
}
let limitedCalls = 0;
const providerBudget = { limit: 1, remaining: 1 };
const failures = [1, 2, 3].map((n) => ({
  name: `failed-${n}`,
  tier: 2,
  fetch: async () => {
    limitedCalls++;
    return null;
  },
}));
const failed = await runPipeline("https://routing.invalid/failure", failures, {
  providerBudget,
});
routing.bounded_failure = {
  strategy_calls: limitedCalls,
  budget: 1,
  unavailable: failed.result.source === "none",
};
const report = {
  evaluated_at: new Date().toISOString(),
  dataset_sha256: createHash("sha256").update(raw).digest("hex"),
  dataset: corpus.description,
  limitations: [
    "Synthetic text-only evidence tasks; no live-site, global-search, model-answer or truth accuracy claim.",
    "Held-out topics are kept separate from development examples; repeated tuning against this report invalidates held-out status.",
    "Lexical baseline is fixed-window token overlap, not a competitive semantic retriever.",
    "Routing timings are synthetic observations; only actual strategy counts/deadline contracts are deterministic.",
  ],
  development: {
    baseline: summary("development", "baseline"),
    current: summary("development", "current"),
  },
  held_out: {
    baseline: summary("held-out", "baseline"),
    current: summary("held-out", "current"),
  },
  routing,
  cases,
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      development: report.development,
      held_out: report.held_out,
      routing,
      output,
    },
    null,
    2,
  ),
);
const integrity = cases.every(
  (c) => c.current.exact_citations && c.current.budget_compliant,
);
const recall =
  report.held_out.current.evidence_recall >=
  report.held_out.baseline.evidence_recall;
process.exitCode =
  integrity &&
  recall &&
  routing.warm.strategy_calls < routing.cold.strategy_calls &&
  limitedCalls === 1 &&
  routing.bounded_failure.unavailable
    ? 0
    : 1;
