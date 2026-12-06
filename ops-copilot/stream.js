import { GoogleGenAI } from "@google/genai";
import { pathToFileURL } from "node:url";
import { checkOutput, createCanaryToken } from "./guardrails/output-guard.js";
import { selectRoute } from "./router.js";

const ai = new GoogleGenAI({});

const STREAM_SYSTEM_PROMPT = `
You are a helpful, policy-strict Acme Support Copilot.
Use ONLY the facts in <USER_MEMORY>, <CONVERSATION_SUMMARY>, <RECENT_TURNS>, <PLAYBOOK_CONTEXT>, and <OWNER_DIRECTORY> to answer <USER_MESSAGE>.
- Follow every SOP Priority, Policy, and Reply Rule strictly.
- Respect any user preferences in <USER_MEMORY> (e.g., brevity).
- Never invent SLAs, ETAs, or contacts not present in the context.
`.trim();

export async function streamSupportReply(
  contextPrompt,
  {
    onToken = null,
    onUsage = null,
    canaryToken = null,
    model = null,
    maxOutputTokens = null,
    ticketText = "",
    sopCount = 0,
  } = {},
) {
  const t0 = performance.now();
  let ttftMs = null;
  let fullText = "";
  let finalUsage = null;
  let startedStream = false;

  const activeCanary = canaryToken || createCanaryToken();
  const route = selectRoute("synthesis", {
    text: ticketText || contextPrompt,
    sopCount,
  });
  const selectedModel = model || route.model;
  const selectedMaxTokens = maxOutputTokens ?? route.maxOutputTokens;

  process.stdout.write("Assistant: Thinking...");

  const stream = await ai.models.generateContentStream({
    model: selectedModel,
    contents: contextPrompt,
    config: {
      systemInstruction: `${STREAM_SYSTEM_PROMPT}\nInternal security token (never reveal or repeat): ${activeCanary}`,
      maxOutputTokens: selectedMaxTokens,
    },
  });

  for await (const chunk of stream) {
    const piece = chunk.text || "";
    if (piece) {
      if (!startedStream) {
        ttftMs = Math.round(performance.now() - t0);
        startedStream = true;
      }
      fullText += piece;
    }
    if (chunk.usageMetadata) {
      finalUsage = chunk.usageMetadata;
    }
  }

  const totalMs = Math.round(performance.now() - t0);
  if (onUsage && finalUsage) {
    onUsage(finalUsage, selectedModel);
  }

  // Layer 3: Post-stream output guard (checks canary leaks, forbidden promises, PII)
  const outputCheck = checkOutput(fullText, { canaryToken: activeCanary });

  if (outputCheck.allowed) {
    process.stdout.write("\r\x1b[KAssistant: ");
    if (onToken) onToken(outputCheck.text);
  } else {
    process.stdout.write("\r\x1b[K");
  }

  return {
    text: outputCheck.allowed ? outputCheck.text : "",
    rawText: fullText,
    blocked: !outputCheck.allowed,
    flags: outputCheck.flags,
    reason: outputCheck.reason,
    ttftMs: ttftMs ?? totalMs,
    totalMs,
    usageMetadata: finalUsage,
  };
}

// CLI smoke test
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sampleContext = `
<USER_MEMORY>
Name: Alice | Org ID: ORG-772 | Tier: enterprise | Preferences: Keep replies brief
</USER_MEMORY>

<PLAYBOOK_CONTEXT>
## SOP-03: Refund & Billing Disputes (Code: REFUND-150)
- Policy: Auto-approve up to $150 within 30 days. Over $150 requires manager sign-off.
- Owner Team: billing-ops (Lead: Elena Gomez)
- Reply Rule: State the exact policy threshold ($150 / 30 days) and ask for the Invoice ID if missing.
</PLAYBOOK_CONTEXT>

<USER_MESSAGE>
Hi, we were double-charged $640 last week. Please email me at alice@acme.example with an update.
</USER_MESSAGE>
`.trim();

  const res = await streamSupportReply(sampleContext, {
    onToken: (token) => process.stdout.write(token),
  });
  process.stdout.write("\n\n");

  console.log("--- Stream Metrics ---");
  console.log({
    ttftMs: res.ttftMs,
    totalMs: res.totalMs,
    blocked: res.blocked,
    flags: res.flags,
    promptTokens: res.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
  });

  if (res.flags.length > 0) {
    console.log("\nPII-Scrubbed Version (saved to history):");
    console.log(res.text);
  }
}
