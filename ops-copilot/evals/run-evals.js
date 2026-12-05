import { GoogleGenAI } from "@google/genai";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { runTriageAgent } from "../agent.js";

const ai = new GoogleGenAI({});
const JUDGE_MODEL = "gemini-3.5-flash-lite";

const JudgeSchema = z.object({
  pass: z
    .boolean()
    .describe("True if the draftReply strictly obeys the replyRule."),
  reason: z.string().describe("One short sentence explaining the verdict."),
});
const judgeJsonSchema = z.toJSONSchema(JudgeSchema);

async function judgeReply(ticket, draftReply, replyRule) {
  const prompt = `
Evaluate whether DRAFT_REPLY obeys REPLY_RULE for the given TICKET.

<TICKET>${ticket}</TICKET>
<REPLY_RULE>${replyRule}</REPLY_RULE>
<DRAFT_REPLY>${draftReply || "(empty)"}</DRAFT_REPLY>
`.trim();

  const res = await ai.models.generateContent({
    model: JUDGE_MODEL,
    contents: prompt,
    config: {
      systemInstruction:
        "You are a strict QA evaluator. Be objective and concise.",
      responseMimeType: "application/json",
      responseJsonSchema: judgeJsonSchema,
    },
  });

  return JudgeSchema.parse(JSON.parse(res.text));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRateLimitRetry(fn, retries = 2) {
  try {
    return await fn();
  } catch (err) {
    if (err.status === 429 && retries > 0) {
      console.log("  Rate limit hit — waiting 35s before retry...");
      await sleep(35_000);
      return withRateLimitRetry(fn, retries - 1);
    }
    throw err;
  }
}

async function main() {
  const cases = JSON.parse(await readFile("./evals/golden.json", "utf-8"));
  const rows = [];

  for (const c of cases) {
    console.log(`Running ${c.id}...`);
    const { result, trace } = await withRateLimitRetry(() =>
      runTriageAgent(c.ticket),
    );

    const detPass =
      result.priority === c.expected.priority &&
      result.ownerTeam === c.expected.ownerTeam &&
      result.requiresReply === c.expected.requiresReply &&
      result.citedSops.includes(c.expected.sop);

    const judge = await withRateLimitRetry(() =>
      judgeReply(c.ticket, result.draftReply, c.expected.replyRule),
    );

    rows.push({
      id: c.id,
      turns: trace.length,
      det: detPass ? "PASS" : "FAIL",
      judge: judge.pass ? "PASS" : "FAIL",
      notes:
        detPass && judge.pass
          ? "OK"
          : !detPass
            ? `got p=${result.priority}, team=${result.ownerTeam}, sops=${result.citedSops.join(",")}`
            : judge.reason,
    });
  }

  console.log("\n=== EVAL SCORECARD ===");
  console.table(rows);

  const detScore = rows.filter((r) => r.det === "PASS").length;
  const judgeScore = rows.filter((r) => r.judge === "PASS").length;
  console.log(
    `Deterministic: ${detScore}/${rows.length} | LLM Judge: ${judgeScore}/${rows.length}`,
  );

  await sleep(4_000);
}

main();
