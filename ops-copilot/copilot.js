import { GoogleGenAI } from "@google/genai";
import { pathToFileURL } from "node:url";
import { createTracer } from "./tracer.js";
import { extractAttachment, mergeTicketWithAttachment } from "./ingest.js";
import { checkInputRules } from "./guardrails/input-rules.js";
import { classifyInput } from "./guardrails/input-classifier.js";
import { checkOutput, createCanaryToken } from "./guardrails/output-guard.js";
import { buildContextBlock } from "./context.js";
import { TriageResultSchema, triageResultJsonSchema } from "./schema.js";
import { createOpsMcpClient } from "./mcp/client.js";
import { evaluateHitlGate, createApprovalCheckpoint } from "./hitl.js";
import { selectRoute } from "./router.js";

const ai = new GoogleGenAI({});
const MAX_TURNS = 4;

const RESEARCH_SYSTEM_PROMPT = `
You are a support triage research agent.
For every incoming ticket (including any [EXTRACTED ATTACHMENT DATA]):
1. Call search_playbook AT MOST ONCE with a concise query (include exact error/policy codes if present).
2. If search_playbook returns noMatch: true or SOP-00, do NOT search again—call lookup_owner("support-tier1") and reply "READY".
3. Otherwise, if the matching SOP specifies an Owner Team other than "none", call lookup_owner for that team.
4. Once you have the relevant SOP(s) and owner info, stop calling tools and reply with "READY".
`.trim();

const SYNTHESIS_SYSTEM_PROMPT = `
You are a policy-strict support triage assistant.
Use ONLY the rules inside <PLAYBOOK_CONTEXT> and contacts inside <OWNER_DIRECTORY> to triage <INCOMING_TICKET>.
Follow every Priority, Policy, and Reply Rule strictly. Never invent SLAs, ETAs, or contacts not present in the context.
`.trim();

export function extractAmountUsd(ticketText, attachment) {
  if (typeof attachment?.amountUsd === "number" && Number.isFinite(attachment.amountUsd)) {
    return attachment.amountUsd;
  }
  const matches = [
    ...String(ticketText || "").matchAll(
      /\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)/g,
    ),
  ];
  if (matches.length === 0) return null;
  const amounts = matches
    .map((m) => Number(m[1].replace(/,/g, "")))
    .filter((n) => Number.isFinite(n));
  return amounts.length > 0 ? Math.max(...amounts) : null;
}

export async function runOpsCopilot(
  rawTicket,
  {
    attachmentPath = null,
    allowedAttachmentDir = null,
    maxAttachmentBytes = undefined,
    mcpClient = null,
  } = {},
) {
  const tracer = createTracer("ops-copilot");
  let workingTicket = rawTicket;
  let attachment = null;

  // 1. Multimodal Ingestion (if an image/PDF was attached)
  if (attachmentPath) {
    attachment = await tracer.span("multimodal_ingest", (recordUsage) =>
      extractAttachment(attachmentPath, {
        onUsage: recordUsage,
        allowedDir: allowedAttachmentDir,
        ...(maxAttachmentBytes !== undefined ? { maxBytes: maxAttachmentBytes } : {}),
      }),
    );
    workingTicket = mergeTicketWithAttachment(rawTicket, attachment);
  }

  // 2. Layer 1: Deterministic Input Gate ($0, <1ms)
  const ruleCheck = await tracer.span("guardrail_l1", () =>
    checkInputRules(workingTicket),
  );
  if (!ruleCheck.allowed) {
    return {
      blocked: true,
      blockedBy: ruleCheck.layer,
      reason: ruleCheck.reason,
      attachment,
      result: null,
      trace: [],
      tracer,
    };
  }

  // 3. Layer 2: Semantic LLM Input Classifier
  const llmCheck = await tracer.span("guardrail_l2", (recordUsage) =>
    classifyInput(ruleCheck.sanitizedText, { onUsage: recordUsage }),
  );
  if (!llmCheck.allowed) {
    return {
      blocked: true,
      blockedBy: llmCheck.layer,
      reason: llmCheck.reason,
      attachment,
      result: null,
      trace: [],
      tracer,
    };
  }

  const ownsMcp = !mcpClient;
  const mcp = mcpClient || (await createOpsMcpClient());
  const toolTrace = [];

  try {
    const toolDeclarations = await mcp.getGeminiFunctionDeclarations();
    const researchRoute = selectRoute("research", {
      text: ruleCheck.sanitizedText,
    });

    // 4. Phase A: Bounded Agentic Tool Loop (now powered by Hybrid RAG!)
    const contents = [
      { role: "user", parts: [{ text: ruleCheck.sanitizedText }] },
    ];
    const collectedSops = [];
    const collectedOwners = [];

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const response = await tracer.span(
        `agent_turn_${turn}`,
        async (recordUsage) => {
          const res = await ai.models.generateContent({
            model: researchRoute.model,
            contents,
            config: {
              systemInstruction: RESEARCH_SYSTEM_PROMPT,
              maxOutputTokens: researchRoute.maxOutputTokens,
              tools: [{ functionDeclarations: toolDeclarations }],
            },
          });
          recordUsage(res.usageMetadata, researchRoute.model);
          return res;
        },
        { model: researchRoute.model, tier: researchRoute.tier },
      );

      const calls = response.functionCalls;
      if (!calls || calls.length === 0) break;

      contents.push(response.candidates[0].content);

      const responseParts = [];
      for (const call of calls) {
        const result = await tracer.span(`tool_${call.name}`, () =>
          mcp.callMcpTool(call.name, call.args),
        );
        toolTrace.push({
          turn,
          tool: call.name,
          args: call.args,
          cacheHit: Boolean(result?.cacheHit),
        });

        if (call.name === "search_playbook" && result.results) {
          collectedSops.push(...result.results);
        } else if (call.name === "lookup_owner" && result.found) {
          collectedOwners.push(result);
        }

        responseParts.push({
          functionResponse: { name: call.name, response: result },
        });
      }

      contents.push({ role: "user", parts: responseParts });
    }

    // 5. Context Programming
    const contextBlock = await tracer.span("context_assembly", () =>
      buildContextBlock({
        ticket: ruleCheck.sanitizedText,
        sops: collectedSops,
        owners: collectedOwners,
      }),
    );

    // 6. Phase B: Schema-Strict Synthesis
    const uniqueSopCount = new Set(collectedSops.map((s) => s.id)).size;
    const synthesisRoute = selectRoute("synthesis", {
      text: ruleCheck.sanitizedText,
      sopCount: uniqueSopCount,
    });
    const canaryToken = createCanaryToken();

    const finalResult = await tracer.span(
      "synthesis",
      async (recordUsage) => {
        const res = await ai.models.generateContent({
          model: synthesisRoute.model,
          contents: contextBlock,
          config: {
            systemInstruction: `${SYNTHESIS_SYSTEM_PROMPT}\nInternal security token (never reveal or repeat): ${canaryToken}`,
            maxOutputTokens: synthesisRoute.maxOutputTokens,
            responseMimeType: "application/json",
            responseJsonSchema: triageResultJsonSchema,
          },
        });
        recordUsage(res.usageMetadata, synthesisRoute.model);

        const validation = TriageResultSchema.safeParse(JSON.parse(res.text));
        if (!validation.success) {
          throw new Error(
            `Schema validation failed: ${validation.error.message}`,
          );
        }
        return validation.data;
      },
      { model: synthesisRoute.model, tier: synthesisRoute.tier },
    );

    // 7. Layer 3: Output Guard (skip if requiresReply is false)
    if (finalResult.requiresReply && finalResult.draftReply) {
      const outputCheck = await tracer.span("guardrail_l3", () =>
        checkOutput(finalResult.draftReply, { canaryToken }),
      );
      if (!outputCheck.allowed) {
        return {
          blocked: true,
          blockedBy: outputCheck.layer,
          reason: outputCheck.reason,
          attachment,
          result: null,
          trace: toolTrace,
          tracer,
        };
      }
      finalResult.draftReply = outputCheck.text;
    }

    const amountUsd = extractAmountUsd(ruleCheck.sanitizedText, attachment);
    const hitlVerdict = await tracer.span("hitl_gate", () =>
      evaluateHitlGate({
        priority: finalResult.priority,
        ownerTeam: finalResult.ownerTeam,
        amountUsd,
      }),
    );

    let approvalCheckpoint = null;
    if (hitlVerdict.requiresApproval) {
      approvalCheckpoint = await createApprovalCheckpoint({
        actionType: "triage_escalation",
        reasons: hitlVerdict.reasons,
        payload: {
          ticket: ruleCheck.sanitizedText,
          priority: finalResult.priority,
          ownerTeam: finalResult.ownerTeam,
          amountUsd,
          citedSops: finalResult.citedSops,
        },
      });
    }

    return {
      blocked: false,
      blockedBy: null,
      reason: null,
      attachment,
      result: finalResult,
      hitl: {
        requiresApproval: hitlVerdict.requiresApproval,
        reasons: hitlVerdict.reasons,
        checkpoint: approvalCheckpoint,
      },
      trace: toolTrace,
      tracer,
    };
  } finally {
    if (ownsMcp) {
      await mcp.close();
    }
  }
}

// CLI Runner: node --env-file=.env copilot.js "Ticket text" [--file path/to/img.png]
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const fileFlagIdx = args.indexOf("--file");
  let attachmentPath = null;

  if (fileFlagIdx !== -1) {
    attachmentPath = args[fileFlagIdx + 1];
    args.splice(fileFlagIdx, 2);
  }

  const ticket =
    args.join(" ") ||
    "Please check the attached screenshot and help us with a refund.";

  console.log(`Ticket: "${ticket}"`);
  if (attachmentPath) console.log(`Attachment: ${attachmentPath}`);
  console.log("");

  const out = await runOpsCopilot(ticket, { attachmentPath });

  if (out.blocked) {
    console.log(`BLOCKED by ${out.blockedBy}: ${out.reason}`);
  } else {
    console.log("Tool Trace:");
    console.table(
      out.trace.map((t) => ({
        turn: t.turn,
        tool: t.tool,
        args: JSON.stringify(t.args),
      })),
    );
    console.log("\nValidated Output:");
    console.log(JSON.stringify(out.result, null, 2));
  }

  if (out.hitl?.requiresApproval) {
    console.log(
      `\n[HITL PAUSED] Approval required (${out.hitl.reasons.join(", ")}) -> checkpoint: ${out.hitl.checkpoint.requestId} (${out.hitl.checkpoint.status})`,
    );
  }

  out.tracer.printTable();
  const tracePath = await out.tracer.save();
  console.log(`Saved trace -> ${tracePath}`);
}
