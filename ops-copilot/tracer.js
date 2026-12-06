import { GoogleGenAI } from "@google/genai";
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { MODEL_RATES_PER_M } from "./router.js";

// Approximate USD per 1M tokens (update anytime pricing changes)
const MODEL_PRICING_PER_1M = {
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-embedding-001": { input: 0.15, output: 0.0 },
};

function estimateCostUsd(model, promptTokens = 0, outputTokens = 0) {
  const rates =
    MODEL_RATES_PER_M[model] || MODEL_RATES_PER_M["gemini-3.5-flash-lite"];
  if (!rates) return 0;
  return (
    (promptTokens / 1_000_000) * rates.input +
    (outputTokens / 1_000_000) * rates.output
  );
}

export function createTracer(runName = "ops-copilot") {
  const startedAt = new Date().toISOString();
  const runId = `${runName}-${Date.now()}`;
  const spans = [];

  async function span(name, fn, meta = {}) {
    const t0 = performance.now();
    let usage = { model: null, promptTokens: 0, outputTokens: 0, costUsd: 0 };

    // Callback passed into fn() so LLM calls can report token usage
    const recordUsage = (usageMetadata, model = "gemini-3.5-flash-lite") => {
      const promptTokens = usageMetadata?.promptTokenCount ?? 0;
      const outputTokens = usageMetadata?.candidatesTokenCount ?? 0;
      usage = {
        model,
        promptTokens,
        outputTokens,
        costUsd: estimateCostUsd(model, promptTokens, outputTokens),
      };
    };

    try {
      const result = await fn(recordUsage);
      spans.push({
        name,
        status: "ok",
        durationMs: Math.round(performance.now() - t0),
        ...usage,
        meta,
      });
      return result;
    } catch (err) {
      spans.push({
        name,
        status: "error",
        durationMs: Math.round(performance.now() - t0),
        ...usage,
        error: err.message,
        meta,
      });
      throw err;
    }
  }

  function recordCacheHit(name, meta = {}) {
    spans.push({
      name,
      status: "ok",
      durationMs: 0,
      model: "cache",
      promptTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      cacheHit: true,
      meta,
    });
  }

  function getSummary() {
    const totalDurationMs = spans.reduce((sum, s) => sum + s.durationMs, 0);
    const totalPromptTokens = spans.reduce((sum, s) => sum + s.promptTokens, 0);
    const totalOutputTokens = spans.reduce((sum, s) => sum + s.outputTokens, 0);
    const totalCostUsd = spans.reduce((sum, s) => sum + s.costUsd, 0);
    const cacheHits = spans.filter((s) => s.cacheHit).length;

    return {
      runId,
      startedAt,
      totals: {
        spans: spans.length,
        cacheHits,
        durationMs: totalDurationMs,
        promptTokens: totalPromptTokens,
        outputTokens: totalOutputTokens,
        costUsd: Number(totalCostUsd.toFixed(6)),
      },
      spans,
    };
  }

  function printTable() {
    const summary = getSummary();
    console.log(`\n=== TRACE: ${summary.runId} ===`);
    console.table(
      summary.spans.map((s) => ({
        span: s.name,
        status: s.status,
        ms: s.durationMs,
        inTok: s.promptTokens,
        outTok: s.outputTokens,
        costUsd: `$${s.costUsd.toFixed(6)}`,
      })),
    );
    console.log(
      `TOTAL: ${summary.totals.durationMs}ms | ` +
        `tokens: ${summary.totals.promptTokens} in / ${summary.totals.outputTokens} out | ` +
        `est. cost: $${summary.totals.costUsd.toFixed(6)} | ` +
        `cache hits: ${summary.totals.cacheHits}`,
    );
  }

  async function save(dir = "./traces") {
    await mkdir(dir, { recursive: true });
    const filePath = `${dir}/${runId}.json`;
    await writeFile(filePath, JSON.stringify(getSummary(), null, 2), "utf-8");
    return filePath;
  }

  return { runId, span, getSummary, printTable, save };
}

// CLI smoke test
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ai = new GoogleGenAI({});
  const tracer = createTracer("smoke-test");

  // Span 1: Local deterministic step ($0)
  await tracer.span("guardrail_l1", async () => {
    await new Promise((r) => setTimeout(r, 15));
    return { allowed: true };
  });

  // Span 2: Real Gemini call with token accounting
  await tracer.span("llm_ping", async (recordUsage) => {
    const res = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: "Reply with exactly two words: Trace ready.",
    });
    recordUsage(res.usageMetadata, "gemini-3.5-flash-lite");
    return res.text;
  });

  tracer.printTable();
  const savedPath = await tracer.save();
  console.log(`Saved trace -> ${savedPath}`);
}
