import { GoogleGenAI } from "@google/genai";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { runOpsCopilot } from "../copilot.js";
import { createOpsMcpClient } from "../mcp/client.js";
import { selectRoute } from "../router.js";

const ai = new GoogleGenAI({});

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

  const route = selectRoute("classifier", { text: prompt });
  const res = await ai.models.generateContent({
    model: route.model,
    contents: prompt,
    config: {
      systemInstruction:
        "You are a strict QA evaluator. Be objective and concise.",
      maxOutputTokens: route.maxOutputTokens,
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
  const mcpClient = await createOpsMcpClient();
  const rows = [];

  try {
    for (const c of cases) {
      console.log(`Running ${c.id}...`);
      const { blocked, reason, result, trace } = await withRateLimitRetry(
        async () => {
          const res = await runOpsCopilot(c.ticket, { mcpClient });
          if (res.blocked && /429|RESOURCE_EXHAUSTED/.test(res.reason || "")) {
            throw Object.assign(new Error(res.reason), { status: 429 });
          }
          return res;
        },
      );

      const detPass =
        !blocked &&
        Boolean(result) &&
        result.priority === c.expected.priority &&
        result.ownerTeam === c.expected.ownerTeam &&
        result.requiresReply === c.expected.requiresReply &&
        result.citedSops.includes(c.expected.sop);

      const judge = result
        ? await withRateLimitRetry(() =>
            judgeReply(c.ticket, result.draftReply, c.expected.replyRule),
          )
        : { pass: false, reason: `Blocked before synthesis: ${reason}` };

      rows.push({
        id: c.id,
        turns: trace.length,
        det: detPass ? "PASS" : "FAIL",
        judge: judge.pass ? "PASS" : "FAIL",
        notes:
          detPass && judge.pass
            ? "OK"
            : !detPass
              ? result
                ? `got p=${result.priority}, team=${result.ownerTeam}, sops=${result.citedSops.join(",")}`
                : `blocked: ${reason}`
              : judge.reason,
      });
    }
  } finally {
    await mcpClient.close();
  }

  console.log("\n=== EVAL SCORECARD ===");
  console.table(rows);

  const detScore = rows.filter((r) => r.det === "PASS").length;
  const judgeScore = rows.filter((r) => r.judge === "PASS").length;
  console.log(
    `Deterministic: ${detScore}/${rows.length} | LLM Judge: ${judgeScore}/${rows.length}`,
  );

  if (detScore < rows.length || judgeScore < rows.length) {
    process.exitCode = 1;
  }
}

main();
