import { pathToFileURL } from "node:url";

export const MODELS = {
  FAST: "gemini-3.1-flash-lite",
  REASONING: "gemini-3.5-flash-lite",
};

// Estimated USD per 1M tokens (verify against your AI Studio billing rates)
export const MODEL_RATES_PER_M = {
  "gemini-2.5-flash-lite": { input: 0.10, output: 0.40 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.50 },
  "gemini-3.5-flash-lite": { input: 0.30, output: 2.50 },
};

const COMPLEXITY_SIGNALS = [
  /\b(p0|outage|breach|vulnerability|exploit|security|ransomware)\b/i,
  /\b(legal|compliance|soc2|gdpr|subpoena|dispute|chargeback)\b/i,
  /\$\s*([5-9]\d{2}|\d{1,3}(,\d{3})+|\d{4,})/,
];

export function selectRoute(task, { text = "", sopCount = 0 } = {}) {
  if (
    task === "classifier" ||
    task === "memory" ||
    task === "compaction" ||
    task === "research"
  ) {
    return {
      model: MODELS.FAST,
      tier: "fast",
      maxOutputTokens: task === "compaction" || task === "research" ? 300 : 256,
      reason: `Utility task (${task}) routed to fast tier`,
    };
  }

  if (task === "ingest") {
    return {
      model: MODELS.FAST,
      tier: "fast",
      maxOutputTokens: 400,
      reason: "Multimodal extraction routed to fast tier",
    };
  }

  const matchedSignals = COMPLEXITY_SIGNALS.filter((rx) => rx.test(text));
  const multiSopConflict = sopCount > 1;
  const longMultiIssue = text.length > 450;

  if (matchedSignals.length > 0 || multiSopConflict || longMultiIssue) {
    const reasons = [];
    if (matchedSignals.length > 0) reasons.push("high-stakes/complex keywords");
    if (multiSopConflict) reasons.push(`multi-SOP (${sopCount})`);
    if (longMultiIssue) reasons.push("long multi-part ticket");

    return {
      model: MODELS.REASONING,
      tier: "reasoning",
      maxOutputTokens: 700,
      reason: `Escalated to reasoning tier: ${reasons.join(", ")}`,
    };
  }

  return {
    model: MODELS.FAST,
    tier: "fast",
    maxOutputTokens: 450,
    reason: "Standard single-issue ticket routed to fast tier",
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cases = [
    { task: "memory", text: "Double-charged $640 on INV-8841" },
    { task: "synthesis", text: "How do I reset my password?", sopCount: 1 },
    { task: "synthesis", text: "Double-charged $640 on INV-8841 and need a refund.", sopCount: 1 },
    { task: "synthesis", text: "Checkout API returning ERR_502 and billing overcharge", sopCount: 2 },
  ];

  console.table(
    cases.map((c) => {
      const route = selectRoute(c.task, c);
      return {
        task: c.task,
        preview: c.text.slice(0, 38),
        tier: route.tier,
        model: route.model,
        maxTok: route.maxOutputTokens,
        reason: route.reason,
      };
    })
  );
}
