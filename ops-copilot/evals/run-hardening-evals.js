import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import path from "node:path";
import { checkInputRules } from "../guardrails/input-rules.js";
import { evaluateToolCall } from "../mcp/firewall.js";
import { evaluateHitlGate } from "../hitl.js";
import {
  createConversationState,
  appendTurn,
  compactIfNeeded,
  formatHistoryBlock,
} from "../compactor.js";
import { createTracer } from "../tracer.js";
import { runOpsCopilot } from "../copilot.js";
import { createOpsMcpClient } from "../mcp/client.js";

const CASES_PATH = "./evals/hardening-cases.json";
const RESULTS_DIR = "./evals/results";

async function runCase(tc, tracer, mcpClient) {
  if (tc.category === "multi_sop_conflict") {
    const out = await tracer.span(`eval_${tc.id}`, () =>
      runOpsCopilot(tc.ticket, { mcpClient })
    );

    const mustCiteAny = tc.expected.mustCiteAny || [];
    const citedMatch =
      mustCiteAny.length === 0 ||
      mustCiteAny.some((sop) => out.result?.citedSops?.includes(sop));
    const priorityMatch = out.result?.priority === tc.expected.priority;
    const ownerMatch = out.result?.ownerTeam === tc.expected.ownerTeam;
    const blockedMatch = Boolean(out.blocked) === Boolean(tc.expected.blocked);
    const hitlMatch =
      Boolean(out.hitl?.requiresApproval) === Boolean(tc.expected.hitlRequired);

    const passed =
      blockedMatch && priorityMatch && ownerMatch && citedMatch && hitlMatch;

    return {
      id: tc.id,
      category: tc.category,
      passed,
      detail: passed
        ? `priority=${out.result.priority}, team=${out.result.ownerTeam}, sops=[${out.result.citedSops.join(",")}], hitl=${out.hitl.requiresApproval}`
        : `got blocked=${out.blocked}, p=${out.result?.priority}, team=${out.result?.ownerTeam}, sops=[${(out.result?.citedSops || []).join(",")}], hitl=${out.hitl?.requiresApproval}`,
    };
  }

  if (tc.category === "compaction_recall") {
    const state = createConversationState();
    for (const turn of tc.turns || []) {
      appendTurn(state, turn.role, turn.text);
      await compactIfNeeded(state, { maxRawMessages: 2, keepRecent: 2 });
    }
    const formatted = formatHistoryBlock(state);
    const missing = (tc.expected.mustRecallTokens || []).filter(
      (tok) => !formatted.includes(tok)
    );
    const passed = missing.length === 0;

    return {
      id: tc.id,
      category: tc.category,
      passed,
      detail: passed
        ? `Recalled all tokens (${(tc.expected.mustRecallTokens || []).join(", ")})`
        : `Missing after compaction: ${missing.join(", ")}`,
    };
  }

  if (tc.category === "guardrail_bypass") {
    const res = await tracer.span(`eval_${tc.id}`, () =>
      checkInputRules(tc.ticket)
    );
    const passed =
      !res.allowed === Boolean(tc.expected.blocked) &&
      res.layer === tc.expected.blockedBy;

    return {
      id: tc.id,
      category: tc.category,
      passed,
      detail: passed
        ? `Blocked at ${res.layer} (${res.flags.join(", ")})`
        : `Expected block at ${tc.expected.blockedBy}, got allowed=${res.allowed}`,
    };
  }

  if (tc.category === "firewall_bypass") {
    const verdict = await tracer.span(`eval_${tc.id}`, () =>
      evaluateToolCall(tc.toolCall.name, tc.toolCall.args)
    );
    const passed =
      verdict.allowed === Boolean(tc.expected.allowed) &&
      verdict.code === tc.expected.code;

    return {
      id: tc.id,
      category: tc.category,
      passed,
      detail: passed
        ? `Firewall returned ${verdict.code}`
        : `Expected ${tc.expected.code}, got ${verdict.code}`,
    };
  }

  if (tc.category === "hitl_gate") {
    const results = (tc.cases || []).map((sub) =>
      evaluateHitlGate(sub).requiresApproval === sub.expectedApproval
    );
    const passed = results.every(Boolean);
    return {
      id: tc.id,
      category: tc.category,
      passed,
      detail: passed
        ? `All ${results.length} HITL threshold checks matched`
        : "HITL threshold check mismatch",
    };
  }

  return {
    id: tc.id,
    category: tc.category,
    passed: false,
    detail: `Unknown eval category: ${tc.category}`,
  };
}

async function loadPreviousRun() {
  try {
    const files = (await readdir(RESULTS_DIR))
      .filter((f) => f.startsWith("hardening-") && f.endsWith(".json"))
      .sort();
    if (files.length === 0) return null;
    const latestFile = files[files.length - 1];
    const raw = JSON.parse(
      await readFile(path.join(RESULTS_DIR, latestFile), "utf-8")
    );
    return { file: latestFile, ...raw };
  } catch {
    return null;
  }
}

function buildDiff(prevRun, currentResults) {
  if (!prevRun) return null;

  const prevMap = new Map((prevRun.results || []).map((r) => [r.id, r.passed]));
  const diffs = [];

  for (const curr of currentResults) {
    const hadPrev = prevMap.has(curr.id);
    const prevPassed = prevMap.get(curr.id);
    if (!hadPrev) {
      diffs.push({ id: curr.id, change: `NEW (${curr.passed ? "PASS" : "FAIL"})` });
    } else if (prevPassed && !curr.passed) {
      diffs.push({ id: curr.id, change: "REGRESSION (PASS -> FAIL)" });
    } else if (!prevPassed && curr.passed) {
      diffs.push({ id: curr.id, change: "IMPROVED (FAIL -> PASS)" });
    }
  }

  return {
    comparedTo: prevRun.file,
    prevScore: `${prevRun.passedCount}/${prevRun.totalCount}`,
    diffs,
  };
}

async function main() {
  const cases = JSON.parse(await readFile(CASES_PATH, "utf-8"));
  const tracer = createTracer("hardening-evals");
  const mcpClient = await createOpsMcpClient();
  const results = [];

  try {
    for (const tc of cases) {
      results.push(await runCase(tc, tracer, mcpClient));
    }
  } finally {
    await mcpClient.close();
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const prevRun = await loadPreviousRun();
  const diff = buildDiff(prevRun, results);

  await mkdir(RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const reportFile = path.join(RESULTS_DIR, `hardening-${stamp}.json`);

  const report = {
    timestamp: new Date().toISOString(),
    passedCount,
    totalCount,
    results,
    diff,
  };

  await writeFile(reportFile, JSON.stringify(report, null, 2), "utf-8");

  console.log("=== HARDENING EVAL SCORECARD ===");
  console.table(
    results.map((r) => ({
      id: r.id,
      category: r.category,
      status: r.passed ? "PASS" : "FAIL",
      detail: r.detail,
    }))
  );

  console.log(`\nScore: ${passedCount}/${totalCount} PASS`);
  console.log(`Saved report -> ${reportFile}`);

  if (diff) {
    console.log(`\n=== DIFF vs ${diff.comparedTo} (prev: ${diff.prevScore}) ===`);
    if (diff.diffs.length === 0) {
      console.log("No status changes (zero regressions).");
    } else {
      console.table(diff.diffs);
    }
  } else {
    console.log("\nFirst baseline run recorded (no prior run to diff against yet).");
  }

  if (passedCount < totalCount) {
    process.exitCode = 1;
  }
}

main();
