import { GoogleGenAI } from "@google/genai";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { pathToFileURL } from "node:url";
import { createTracer } from "./tracer.js";
import { extractAttachment, mergeTicketWithAttachment } from "./ingest.js";
import { checkInputRules } from "./guardrails/input-rules.js";
import { classifyInput } from "./guardrails/input-classifier.js";
import { createCanaryToken } from "./guardrails/output-guard.js";
import { createOpsMcpClient } from "./mcp/client.js";
import { buildContextBlock } from "./context.js";
import {
  loadMemory,
  updateMemoryFromTurn,
  formatMemoryBlock,
} from "./memory.js";
import {
  createConversationState,
  appendTurn,
  compactIfNeeded,
  formatHistoryBlock,
} from "./compactor.js";
import { streamSupportReply } from "./stream.js";
import { selectRoute } from "./router.js";

const ai = new GoogleGenAI({});
const MAX_TURNS = 3;

const RESEARCH_SYSTEM_PROMPT = `
You are a support triage research agent in a live multi-turn chat.
Use <USER_MEMORY>, <CONVERSATION_SUMMARY>, <RECENT_TURNS>, and the latest <USER_MESSAGE>:
1. If the message needs policy/SOP rules, call search_playbook AT MOST ONCE with a concise query (include exact error/policy codes if present).
2. If no specific SOP matches (SOP-00), call lookup_owner("support-tier1") and stop calling tools immediately.
3. Otherwise, if the SOP specifies an Owner Team other than "none", call lookup_owner for that team and stop calling tools immediately.
4. If the question is already answered in <CONVERSATION_SUMMARY> or <RECENT_TURNS>, call NO tools and reply "READY".
`.trim();

async function handleTurn({
  userId,
  rawMessage,
  attachmentPath,
  convState,
  tracer,
  mcpClient = null,
  canaryToken = null,
}) {
  let profile = await loadMemory(userId);
  let workingMessage = rawMessage;

  // 1. Optional mid-chat multimodal attachment
  if (attachmentPath) {
    const extracted = await tracer.span("multimodal_ingest", (recordUsage) =>
      extractAttachment(attachmentPath, { onUsage: recordUsage }),
    );
    workingMessage = mergeTicketWithAttachment(rawMessage, extracted);
  }

  // 2. Layer 1: Deterministic Input Gate
  const ruleCheck = await tracer.span("guardrail_l1", () =>
    checkInputRules(workingMessage),
  );
  if (!ruleCheck.allowed) {
    const blockedMsg = `Blocked (${ruleCheck.reason}).`;
    console.log(`Assistant: ${blockedMsg}\n`);
    return { reply: blockedMsg, profile };
  }

  // 3. Layer 2: Semantic LLM Input Classifier
  const llmCheck = await tracer.span("guardrail_l2", (recordUsage) =>
    classifyInput(ruleCheck.sanitizedText, { onUsage: recordUsage }),
  );
  if (!llmCheck.allowed) {
    const blockedMsg = `Blocked (${llmCheck.reason}).`;
    console.log(`Assistant: ${blockedMsg}\n`);
    return { reply: blockedMsg, profile };
  }

  const cleanMessage = ruleCheck.sanitizedText;

  // 4. Phase A: Bounded Tool Research Loop
  const memoryBlock = formatMemoryBlock(profile);
  const historyBlock = formatHistoryBlock(convState);

  const researchPrompt = [
    memoryBlock,
    "",
    historyBlock,
    "",
    "<USER_MESSAGE>",
    cleanMessage,
    "</USER_MESSAGE>",
  ].join("\n");

  const ownsMcp = !mcpClient;
  const mcp = mcpClient || (await createOpsMcpClient());

  try {
    const toolDeclarations = await mcp.getGeminiFunctionDeclarations();
    const researchRoute = selectRoute("research", { text: cleanMessage });

    const contents = [{ role: "user", parts: [{ text: researchPrompt }] }];
    const collectedSops = [];
    const collectedOwners = [];

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const res = await tracer.span(
        `agent_turn_${turn}`,
        async (recordUsage) => {
          const out = await ai.models.generateContent({
            model: researchRoute.model,
            contents,
            config: {
              systemInstruction: RESEARCH_SYSTEM_PROMPT,
              maxOutputTokens: researchRoute.maxOutputTokens,
              tools: [{ functionDeclarations: toolDeclarations }],
            },
          });
          recordUsage(out.usageMetadata, researchRoute.model);
          return out;
        },
        { model: researchRoute.model, tier: researchRoute.tier },
      );

      const calls = res.functionCalls;
      if (!calls || calls.length === 0) break;

      contents.push(res.candidates[0].content);
      const responseParts = [];

      for (const call of calls) {
        const toolResult = await tracer.span(`tool_${call.name}`, () =>
          mcp.callMcpTool(call.name, call.args),
        );
        if (call.name === "search_playbook" && toolResult.results) {
          collectedSops.push(...toolResult.results);
        } else if (call.name === "lookup_owner" && toolResult.found) {
          collectedOwners.push(toolResult);
        }
        responseParts.push({
          functionResponse: { name: call.name, response: toolResult },
        });
      }

      contents.push({ role: "user", parts: responseParts });
    }

    // 5. Context Programming + Live Streaming Reply
    const contextSections = [
      memoryBlock,
      "",
      historyBlock,
      "",
      "<USER_MESSAGE>",
      cleanMessage,
      "</USER_MESSAGE>",
    ];

    if (collectedSops.length > 0 || collectedOwners.length > 0) {
      const retrievedContext = buildContextBlock({
        sops: collectedSops,
        owners: collectedOwners,
        includeTicket: false,
      });
      contextSections.splice(4, 0, "", retrievedContext);
    }

    const fullStreamContext = contextSections.join("\n");
    const uniqueSopCount = new Set(collectedSops.map((s) => s.id)).size;
    const streamRoute = selectRoute("synthesis", {
      text: cleanMessage,
      sopCount: uniqueSopCount,
    });

    const streamRes = await tracer.span(
      "stream_reply",
      async (recordUsage) => {
        const out = await streamSupportReply(fullStreamContext, {
          onToken: (token) => process.stdout.write(token),
          onUsage: recordUsage,
          canaryToken,
          model: streamRoute.model,
          maxOutputTokens: streamRoute.maxOutputTokens,
          ticketText: cleanMessage,
          sopCount: uniqueSopCount,
        });
        return out;
      },
      { model: streamRoute.model, tier: streamRoute.tier },
    );

    const finalReply = streamRes.blocked
      ? "I couldn't complete that response safely. Please rephrase your request."
      : streamRes.text;

    if (streamRes.blocked) {
      console.log(`Assistant: ${finalReply}`);
    } else {
      process.stdout.write("\n");
    }
    console.log(
      `[ttft: ${streamRes.ttftMs}ms | total: ${streamRes.totalMs}ms | flags: ${streamRes.flags.join(",") || "none"}]\n`,
    );

    // 6. Update Short-Term History + Auto-Compact + Update Long-Term Memory
    appendTurn(convState, "user", cleanMessage);
    appendTurn(convState, "assistant", finalReply);

    const compactStatus = await tracer.span(
      "context_compaction",
      (recordUsage) =>
        compactIfNeeded(convState, {
          maxRawMessages: 4,
          keepRecent: 2,
          onUsage: recordUsage,
        }),
    );
    if (compactStatus.compacted) {
      console.log(
        `[compacted ${compactStatus.compactedCount} older messages -> summary ready]\n`,
      );
    }

    profile = await tracer.span("memory_update", (recordUsage) =>
      updateMemoryFromTurn(userId, cleanMessage, finalReply, {
        onUsage: recordUsage,
      }),
    );

    return { reply: finalReply, profile };
  } finally {
    if (ownsMcp) {
      await mcp.close();
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const userIdx = args.indexOf("--user");
  const userId = userIdx !== -1 ? args[userIdx + 1] : "alice";

  const tracer = createTracer(`chat-${userId}`);
  const convState = createConversationState();
  const canaryToken = createCanaryToken();
  const mcpClient = await createOpsMcpClient();
  let profile = await loadMemory(userId);

  const rl = readline.createInterface({ input, output });
  let rlClosed = false;
  rl.on("close", () => {
    rlClosed = true;
  });

  console.log(`=== ops-copilot v2 Chat (user: ${userId}) ===`);
  console.log(
    `Loaded profile: name=${profile.name ?? "unknown"}, org=${profile.orgId ?? "unknown"}, tier=${profile.tier}`,
  );
  console.log(
    "Commands: /attach <path> <message> | /memory | /trace | /exit\n",
  );

  try {
    while (!rlClosed) {
      let rawLine;
      try {
        rawLine = await rl.question("You: ");
      } catch (err) {
        if (err?.code === "ERR_USE_AFTER_CLOSE") break;
        throw err;
      }
      const line = rawLine.trim();
      if (!line) continue;

      if (line === "/exit" || line === "/quit") break;

      if (line === "/memory") {
        console.log("\n" + formatMemoryBlock(profile) + "\n");
        continue;
      }

      if (line === "/trace") {
        tracer.printTable();
        console.log("");
        continue;
      }

      let attachmentPath = null;
      let message = line;

      if (line.startsWith("/attach ")) {
        const rest = line.slice("/attach ".length).trim();
        const spaceIdx = rest.indexOf(" ");
        if (spaceIdx === -1) {
          console.log("Usage: /attach <file-path> <your message>\n");
          continue;
        }
        attachmentPath = rest.slice(0, spaceIdx).trim();
        message = rest.slice(spaceIdx + 1).trim();
      }

      const out = await handleTurn({
        userId,
        rawMessage: message,
        attachmentPath,
        convState,
        tracer,
        mcpClient,
        canaryToken,
      });
      profile = out.profile;
    }
  } finally {
    rl.close();
    await mcpClient.close();
    tracer.printTable();
    const saved = await tracer.save();
    console.log(`Saved session trace -> ${saved}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
