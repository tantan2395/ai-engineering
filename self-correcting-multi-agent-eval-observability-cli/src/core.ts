import { GoogleGenAI } from "@google/genai";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ai = new GoogleGenAI({});

export const MODELS = {
  FAST: "gemini-2.5-flash-lite",
  BALANCED: "gemini-3.5-flash-lite",
  REASONING: "gemini-3.1-flast-lite",
  EMBED: "gemini-embedding-001",
} as const;

export type ModelName = (typeof MODELS)[keyof typeof MODELS];

export type PipelineTask =
  "guardrail" | "ingest" | "research" | "analyst" | "draft" | "judge";

export interface SamplingConfig {
  temperature: number;
  topP: number;
  topK: number;
  maxOutputTokens: number;
}

export interface RouteDecision {
  task: PipelineTask;
  model: ModelName;
  sampling: SamplingConfig;
  reason: string;
}

export interface SpanRecord {
  name: string;
  model?: string | undefined;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  cacheHit: boolean;
  meta?: Record<string, unknown> | undefined;
}

export interface ExternalObservabilityHook {
  onSpan?: (span: SpanRecord, runId: string) => Promise<void> | void;
  onRunComplete?: (summary: {
    runId: string;
    totalMs: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCostUsd: number;
    spans: SpanRecord[];
  }) => Promise<void> | void;
}

const RATES_PER_1M: Record<string, { input: number; output: number }> = {
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.1-flast-lite": { input: 0.25, output: 1.5 },
  "gemini-embedding-001": { input: 0.15, output: 0 },
} as const;

export function estimateCostUsd(
  model: string | undefined,
  inputTokens: number,
  outputTokens: number,
): number {
  if (!model || !RATES_PER_1M[model]) return 0;
  const rates = RATES_PER_1M[model];
  const cost =
    (inputTokens / 1_000_000) * rates.input +
    (outputTokens / 1_000_000) * rates.output;
  return Number(cost.toFixed(6));
}

export function selectModelAndSampling(
  task: PipelineTask,
  opts: {
    promptText?: string;
    temperatureOverride?: number;
    topPOverride?: number;
    topKOverride?: number;
  } = {},
): RouteDecision {
  const text = opts.promptText ?? "";
  const highStakes =
    /\b(p0|outage|breach|security|compliance|refund|dispute|override)\b/i.test(
      text,
    ) || text.length > 500;
  let model: ModelName = MODELS.FAST;
  let defaults: SamplingConfig = {
    temperature: 0.2,
    topP: 0.9,
    topK: 20,
    maxOutputTokens: 500,
  };
  let reason = "Default fast utility route";

  if (task === "guardrail" || task === "judge") {
    model = MODELS.FAST;
    defaults = { temperature: 0.0, topP: 0.8, topK: 10, maxOutputTokens: 400 };
    reason = "Deterministic low-temperature grading/guardrail route";
  } else if (task === "ingest") {
    model = MODELS.BALANCED;
    defaults = { temperature: 0.1, topP: 0.85, topK: 20, maxOutputTokens: 600 };
    reason = "Structured multimodal extraction route";
  } else if (task === "research") {
    model = highStakes ? MODELS.BALANCED : MODELS.FAST;
    defaults = { temperature: 0.2, topP: 0.9, topK: 20, maxOutputTokens: 500 };
    reason = highStakes
      ? "Balanced research route for high-stakes/long query"
      : "Fast research route";
  } else if (task === "analyst" || task === "draft") {
    model = highStakes ? MODELS.REASONING : MODELS.BALANCED;
    defaults = {
      temperature: highStakes ? 0.3 : 0.4,
      topP: 0.92,
      topK: 32,
      maxOutputTokens: highStakes ? 900 : 650,
    };
    reason = highStakes
      ? "Escalated reasoning route for complex/high-stakes synthesis"
      : "Balanced synthesis route";
  }

  return {
    task,
    model,
    sampling: {
      temperature: opts.temperatureOverride ?? defaults.temperature,
      topP: opts.topPOverride ?? defaults.topP,
      topK: opts.topKOverride ?? defaults.topK,
      maxOutputTokens: defaults.maxOutputTokens,
    },
    reason,
  };
}

export class LabTracer {
  public readonly runId: string;
  private readonly spans: SpanRecord[] = [];
  private readonly hook?: ExternalObservabilityHook | undefined;

  constructor(label = "run", hook?: ExternalObservabilityHook) {
    this.runId = `${label}-${Date.now()}`;
    this.hook = hook;
  }

  async span<T>(
    name: string,
    fn: (
      recordUsage: (
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
        },
        model?: string,
      ) => void,
      markCacheHIt: () => void,
    ) => Promise<T>,
    meta?: Record<string, unknown>,
  ): Promise<T> {
    const start = performance.now();
    let inputTokens = 0;
    let outputTokens = 0;
    let modelName: string | undefined;
    let cacheHit = false;

    const recordUsage = (
      usage?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      },
      model?: string,
    ) => {
      inputTokens += usage?.promptTokenCount ?? 0;
      outputTokens += usage?.candidatesTokenCount ?? 0;
      if (model) modelName = model;
    };

    const markCacheHIt = () => {
      cacheHit = true;
    };

    try {
      return await fn(recordUsage, markCacheHIt);
    } finally {
      const durationMs = Math.round(performance.now() - start);
      const record: SpanRecord = {
        name,
        model: modelName,
        durationMs,
        inputTokens,
        outputTokens,
        costUsd: estimateCostUsd(modelName, inputTokens, outputTokens),
        cacheHit,
        meta,
      };
      this.spans.push(record);
      if (this.hook?.onSpan) {
        await this.hook.onSpan(record, this.runId);
      }
    }
  }

  summary() {
    const totalMs = this.spans.reduce((acc, s) => acc + s.durationMs, 0);
    const totalInputTokens = this.spans.reduce(
      (acc, s) => acc + s.inputTokens,
      0,
    );

    const totalOutputTokens = this.spans.reduce(
      (acc, s) => acc + s.outputTokens,
      0,
    );
    const totalCostUsd = Number(
      this.spans.reduce((acc, s) => acc + s.costUsd, 0).toFixed(6),
    );

    return {
      runId: this.runId,
      totalMs,
      totalInputTokens,
      totalOutputTokens,
      totalCostUsd,
      spans: this.spans,
    };
  }

  printTable(): void {
    const s = this.summary();
    console.log(`\n=== TRACE: ${s.runId}`);
    console.table(
      s.spans.map((sp) => ({
        span: sp.name,
        model: sp.model ?? "local",
        ms: sp.durationMs,
        inTok: sp.inputTokens,
        outTok: sp.outputTokens,
        costUsd: `$${sp.costUsd.toFixed(6)}`,
        cache: sp.cacheHit ? "HIT" : "miss",
      })),
    );
    console.log(
      `Total: ${s.totalMs}ms | Tokens: ${s.totalInputTokens} in / ${s.totalOutputTokens} out | Est. Cost: $${s.totalCostUsd.toFixed(6)}`,
    );
  }

  async save(dir = "./traces"): Promise<string> {
    await mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${this.runId}.json`);
    const data = this.summary();
    await writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
    if (this.hook?.onRunComplete) {
      await this.hook.onRunComplete(data);
    }
    return filePath;
  }
}

export interface SopDocument {
  id: string;
  title: string;
  content: string;
  embedding: number[];
}

export interface RankedSop {
  id: string;
  title: string;
  content: string;
  vectorScore: number;
  bm25Score: number;
  rrfScore: number;
}

export interface VectorStoreAdapter {
  name: string;
  loadAll(): Promise<SopDocument[]>;
  saveAll(docs: SopDocument[]): Promise<void>;
}

export class JsonVectorStoreAdapter implements VectorStoreAdapter {
  public readonly name = "local-json";
  private readonly filePath: string;

  constructor(filePath = "./data/sop-index.json") {
    this.filePath = filePath;
  }

  async loadAll(): Promise<SopDocument[]> {
    const raw = await readFile(this.filePath, "utf-8");
    return JSON.parse(raw) as SopDocument[];
  }

  async saveAll(docs: SopDocument[]): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(docs, null, 2), "utf-8");
  }
}

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9_-]+/g) ?? [];
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const len = Math.min(a.length, b.length);

  for (let i = 0; i < len; i++) {
    const valA = a[i] ?? 0;
    const valB = b[i] ?? 0;

    dot += valA * valB;
    normA += valA * valA;
    normB += valB * valB;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function rankBm25(
  query: string,
  docs: SopDocument[],
  k1 = 1.5,
  b = 0.75,
): Map<string, number> {
  const queryTerms = tokenize(query);
  const docTokens = docs.map((d) => tokenize(d.content));
  const N = docs.length || 1;
  const avgLen =
    docTokens.reduce((sum, tokens) => sum + tokens.length, 0) / N || 1;

  const scores = new Map<string, number>();

  docs.forEach((doc, idx) => {
    const tokens = docTokens[idx];
    const dl = tokens?.length ?? 0;
    let score = 0;

    for (const term of queryTerms) {
      const tf = tokens?.filter((t) => t === term).length ?? 0;
      if (tf === 0) continue;
      const df = docTokens.filter((dt) => dt.includes(term)).length;
      const idf = Math.log((N - df + 0.5) / (df + 0.5) + 1);
      score +=
        idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgLen))));
    }

    scores.set(doc.id, Number(score.toFixed(4)));
  });
  return scores;
}

export type TaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export async function embedSopText(
  text: string,
  taskType: TaskType,
): Promise<number[]> {
  const res = await ai.models.embedContent({
    model: MODELS.EMBED,
    contents: text,
    config: {
      taskType,
      outputDimensionality: 768,
    },
  });
  const values = res.embeddings?.[0]?.values;
  if (!values || values.length === 0) {
    throw new Error("Empty embedding returned by Gemini");
  }

  return values;
}

export async function buildSopIndex(
  markdownPath = "./data/sops.md",
  store: VectorStoreAdapter = new JsonVectorStoreAdapter(),
): Promise<SopDocument[]> {
  const md = await readFile(markdownPath, "utf-8");
  const chunks = md
    .split(/^## /m)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((block) => {
      const firstLine = block.split("\n")[0] ?? "SOP-UNKNOWN";
      const match = firstLine.match(/^(SOP-[A-Z0-9_-]+):/i);
      return {
        id: match?.[1]?.toUpperCase() ?? "SOP-UNKNOWN",
        title: firstLine.trim(),
        content: `## ${block}`,
      };
    });

  const docs: SopDocument[] = [];
  for (const chunk of chunks) {
    const embedding = await embedSopText(chunk.content, "RETRIEVAL_DOCUMENT");
    docs.push({ ...chunk, embedding });
  }

  await store.saveAll(docs);
  return docs;
}

export async function hybridSearchSops(
  query: string,
  opts: {
    topK?: number;
    minVectorScore?: number;
    minBm25Score?: number;
    vectorWeight?: number;
    bm25Weight?: number;
    rrfK?: number;
    store?: VectorStoreAdapter;
  } = {},
): Promise<RankedSop[]> {
  const topK = opts.topK ?? 3;
  const minVectorScore = opts.minVectorScore ?? 0.55;
  const minBm25Score = opts.minBm25Score ?? 1.0;
  const vectorWeight = opts.vectorWeight ?? 2.0;
  const bm25Weight = opts.bm25Weight ?? 1.0;
  const rrfK = opts.rrfK ?? 60;
  const store = opts.store ?? new JsonVectorStoreAdapter();

  const docs = await store.loadAll();
  const queryVec = await embedSopText(query, "RETRIEVAL_QUERY");
  const bm25Map = rankBm25(query, docs);

  // Score all docs first before any filtering (both Vector and BM25)
  const scoredDocs = docs.map((doc) => ({
    doc,
    vectorScore: Number(cosineSimilarity(queryVec, doc.embedding).toFixed(4)),
    bm25Score: bm25Map.get(doc.id) ?? 0,
  }));

  // Rank both lists independently across the full index
  const vectorRanked = [...scoredDocs].sort(
    (a, b) => b.vectorScore - a.vectorScore,
  );
  const bm25Ranked = [...scoredDocs]
    .filter((entry) => entry.bm25Score > 0)
    .sort((a, b) => b.bm25Score - a.bm25Score);

  // Compute weighted Reciprocal Rank Fusion (RRF) for all docs
  const rrfMap = new Map<string, number>();
  vectorRanked.forEach((entry, idx) => {
    rrfMap.set(
      entry.doc.id,
      (rrfMap.get(entry.doc.id) ?? 0) + vectorWeight / (rrfK + idx + 1),
    );
  });

  bm25Ranked.forEach((entry, idx) => {
    rrfMap.set(
      entry.doc.id,
      (rrfMap.get(entry.doc.id) ?? 0) + bm25Weight / (rrfK + idx + 1),
    );
  });

  // Filter AFTER RRF so strong exact-code/BM25 matches even if vectorScore < minVectorScore
  return scoredDocs
    .filter(
      ({ vectorScore, bm25Score }) =>
        vectorScore >= minVectorScore || bm25Score >= minBm25Score,
    )
    .map(({ doc, vectorScore, bm25Score }) => ({
      id: doc.id,
      title: doc.title,
      content: doc.content,
      vectorScore,
      bm25Score,
      rrfScore: Number((rrfMap.get(doc.id) ?? 0).toFixed(4)),
    }))
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, topK);
}

// CLI Smoke test
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const cmd = process.argv[2];
  const tracer = new LabTracer("m1-core");
  if (cmd === "index") {
    const docs = await tracer.span("build_sop_index", () => buildSopIndex());
    console.log(`Indexed ${docs.length} SOPs.`);
    tracer.printTable();
  } else {
    const query = cmd ?? "Checkout returning ERR_502 on payment";
    const hits = await tracer.span("hybrid_search", () =>
      hybridSearchSops(query, { topK: 3 }),
    );
    console.log(`Query: "${query}"`);
    console.table(
      hits.map(({ id, vectorScore, bm25Score, rrfScore }) => ({
        id,
        vectorScore,
        bm25Score,
        rrfScore,
      })),
    );
    tracer.printTable();
  }
}
