import { GoogleGenAI } from "@google/genai";
import { pathToFileURL } from "node:url";
import { toolDeclarations, executeTool } from "./tools.js";
import { buildContextBlock } from "./context.js";
import { TriageResultSchema, triageResultJsonSchema } from "./schema.js";

const ai = new GoogleGenAI({});
const MODEL = "gemini-3.5-flash-lite";
const MAX_TURNS = 4;

const RESEARCH_SYSTEM_PROMPT = `
You are a support triage research agent.
For every incoming ticket:
1. Call search_playbook with a concise query to find the matching SOP rules.
2. If the matching SOP specifies an Owner Team other than "none", call lookup_owner for that team.
3. Once you have the relevant SOP(s) and owner info, stop calling tools and reply with "READY".
`.trim();

const SYNTHESIS_SYSTEM_PROMPT = `
You are a policy-strict support triage assistant.
Use ONLY the rules inside <PLAYBOOK_CONTEXT> and contacts inside <OWNER_DIRECTORY> to triage <INCOMING_TICKET>.
Follow every Priority, Policy, and Reply Rule strictly. Never invent SLAs, ETAs, or contacts not present in the context.
`.trim();

export async function runTriageAgent(ticket) {
  const contents = [{ role: "user", parts: [{ text: ticket }] }];
  const collectedSops = [];
  const collectedOwners = [];
  const trace = [];

  // Phase A: Bounded Agentic Tool Loop
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: {
        systemInstruction: RESEARCH_SYSTEM_PROMPT,
        tools: [{ functionDeclarations: toolDeclarations }],
      },
    });

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) break;

    contents.push(response.candidates[0].content);

    const responseParts = [];
    for (const call of calls) {
      const result = await executeTool(call.name, call.args);
      trace.push({ turn, tool: call.name, args: call.args });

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

  // Phase B: Context Programming + Schema-Strict Synthesis
  const contextBlock = buildContextBlock({
    ticket,
    sops: collectedSops,
    owners: collectedOwners,
  });

  const finalRes = await ai.models.generateContent({
    model: MODEL,
    contents: contextBlock,
    config: {
      systemInstruction: SYNTHESIS_SYSTEM_PROMPT,
      responseMimeType: "application/json",
      responseJsonSchema: triageResultJsonSchema,
    },
  });

  const parsed = JSON.parse(finalRes.text);
  const validation = TriageResultSchema.safeParse(parsed);
  if (!validation.success) {
    throw new Error(`Schema validation failed: ${validation.error.message}`);
  }

  return { result: validation.data, trace };
}

// CLI test runner
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ticket =
    process.argv[2] ||
    "Hi, we were double-charged $640 last week and need a refund ASAP.";

  console.log(`Ticket: "${ticket}"\n`);
  const { result, trace } = await runTriageAgent(ticket);

  console.log("Tool Trace:");
  console.table(
    trace.map((t) => ({
      turn: t.turn,
      tool: t.tool,
      args: JSON.stringify(t.args),
    })),
  );
  console.log("\nValidated Output:");
  console.log(JSON.stringify(result, null, 2));
}
