import { GoogleGenAI } from "@google/genai";
import { pathToFileURL } from "node:url";
import { selectRoute } from "./router.js";

const ai = new GoogleGenAI({});

const COMPACT_SYSTEM_PROMPT = `
You are a conversation context compactor for a support copilot.
Merge the <EXISTING_SUMMARY> and <OLDER_TURNS> into a single, concise factual summary (max 5 bullet points).
Preserve exact IDs (invoice IDs, error codes, org IDs), dollar amounts, SOPs cited, and unresolved questions.
Drop pleasantries, filler, and repeated phrasing.
`.trim();

export function createConversationState() {
  return {
    summary: "",
    recentTurns: [], // [{ role: "user" | "assistant", text: "..." }]
  };
}

export function appendTurn(state, role, text) {
  state.recentTurns.push({ role, text: text.trim() });
}

export async function compactIfNeeded(
  state,
  { maxRawMessages = 4, keepRecent = 2, onUsage } = {}
) {
  if (state.recentTurns.length <= maxRawMessages) {
    return { compacted: false, compactedCount: 0 };
  }

  const cutoff = state.recentTurns.length - keepRecent;
  const olderTurns = state.recentTurns.slice(0, cutoff);
  const keptTurns = state.recentTurns.slice(cutoff);

  const olderTranscript = olderTurns
    .map((t) => `${t.role.toUpperCase()}: ${t.text}`)
    .join("\n");

  const prompt = [
    "<EXISTING_SUMMARY>",
    state.summary || "(none)",
    "</EXISTING_SUMMARY>",
    "",
    "<OLDER_TURNS>",
    olderTranscript,
    "</OLDER_TURNS>",
  ].join("\n");

  const route = selectRoute("compaction", { text: olderTranscript });
  const res = await ai.models.generateContent({
    model: route.model,
    contents: prompt,
    config: {
      systemInstruction: COMPACT_SYSTEM_PROMPT,
      maxOutputTokens: route.maxOutputTokens,
    },
  });

  if (onUsage) onUsage(res.usageMetadata, route.model);

  state.summary = (res.text || state.summary).trim();
  state.recentTurns = keptTurns;

  return { compacted: true, compactedCount: olderTurns.length };
}

export function formatHistoryBlock(state) {
  const recentLines = state.recentTurns.length
    ? state.recentTurns.map((t) => `${t.role.toUpperCase()}: ${t.text}`).join("\n")
    : "No recent turns.";

  return [
    "<CONVERSATION_SUMMARY>",
    state.summary || "No prior summary.",
    "</CONVERSATION_SUMMARY>",
    "",
    "<RECENT_TURNS>",
    recentLines,
    "</RECENT_TURNS>",
  ].join("\n");
}

// CLI smoke test: simulates 3 exchanges (6 messages) to trigger compaction
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const state = createConversationState();

  const exchanges = [
    [
      "Hi, I'm Alice from ORG-772. We were double-charged $640 on INV-8841.",
      "Thanks Alice. Because $640 exceeds our $150 auto-approval limit (SOP-03), I've routed INV-8841 to billing-ops for manager sign-off.",
    ],
    [
      "Also, our checkout API just started throwing ERR_502 for everyone!",
      "I'm escalating ERR_502 to platform-eng under SOP-01 (urgent). Engineering is investigating, though I cannot promise an exact ETA.",
    ],
    [
      "Got it. While we wait, can you confirm if SAML SSO is included in our Enterprise plan?",
      "Yes, SAML SSO is supported on Enterprise. Let me know if you need help configuring your IdP.",
    ],
  ];

  for (let i = 0; i < exchanges.length; i++) {
    const [userMsg, botMsg] = exchanges[i];
    appendTurn(state, "user", userMsg);
    appendTurn(state, "assistant", botMsg);

    const status = await compactIfNeeded(state, {
      maxRawMessages: 4,
      keepRecent: 2,
    });

    console.log(
      `After Exchange ${i + 1}: compacted=${status.compacted} | ` +
        `rawMessages=${state.recentTurns.length} | ` +
        `summaryChars=${state.summary.length}`
    );
  }

  console.log("\nFinal Formatted History Block:\n");
  console.log(formatHistoryBlock(state));
}
