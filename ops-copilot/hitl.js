import { z } from "zod";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const APPROVALS_DIR = "./approvals";
const REFUND_THRESHOLD_USD = 150;

export const ApprovalRecordSchema = z.object({
  requestId: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  actionType: z.string(),
  reasons: z.array(z.string()),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
  decidedBy: z.string().nullable().default(null),
  decisionNote: z.string().nullable().default(null),
});

function buildRequestId(actionType, payload) {
  const hash = createHash("sha256")
    .update(`${actionType}:${JSON.stringify(payload)}`)
    .digest("hex")
    .slice(0, 10);
  return `hitl-${hash}`;
}

/**
 * Evaluates whether a triage result or action needs a Human-in-the-Loop checkpoint.
 */
export function evaluateHitlGate({
  priority = "low",
  ownerTeam = "none",
  amountUsd = null,
  actionType = "triage_execution",
} = {}) {
  const reasons = [];

  if (typeof amountUsd === "number" && amountUsd > REFUND_THRESHOLD_USD) {
    reasons.push(`amount_over_${REFUND_THRESHOLD_USD}_usd ($${amountUsd})`);
  }

  if (priority === "urgent") {
    reasons.push("urgent_priority_escalation");
  }

  if (ownerTeam === "security-ops") {
    reasons.push(`sensitive_team_escalation (${ownerTeam})`);
  } else if (
    ownerTeam === "billing-ops" &&
    typeof amountUsd === "number" &&
    amountUsd > REFUND_THRESHOLD_USD
  ) {
    reasons.push(`sensitive_team_high_value (${ownerTeam})`);
  }

  return {
    requiresApproval: reasons.length > 0,
    reasons,
    thresholdUsd: REFUND_THRESHOLD_USD,
  };
}

export async function createApprovalCheckpoint({
  actionType = "triage_execution",
  reasons = [],
  payload = {},
} = {}) {
  await mkdir(APPROVALS_DIR, { recursive: true });
  const now = new Date().toISOString();
  const requestId = buildRequestId(actionType, payload);
  const filePath = path.join(APPROVALS_DIR, `${requestId}.json`);

  // Keep existing record if already created
  try {
    const existing = JSON.parse(await readFile(filePath, "utf-8"));
    return ApprovalRecordSchema.parse(existing);
  } catch {
    // Create new pending record
  }

  const record = ApprovalRecordSchema.parse({
    requestId,
    status: "pending",
    actionType,
    reasons,
    payload,
    createdAt: now,
    updatedAt: now,
    decidedBy: null,
    decisionNote: null,
  });

  await writeFile(filePath, JSON.stringify(record, null, 2), "utf-8");
  return record;
}

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function resolveApprovalPath(requestId) {
  if (typeof requestId !== "string" || !SAFE_REQUEST_ID_RE.test(requestId)) {
    throw new Error(`Invalid requestId "${requestId}"`);
  }
  const base = path.resolve(APPROVALS_DIR);
  const resolved = path.resolve(base, `${requestId}.json`);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error(`Invalid approval path for requestId "${requestId}"`);
  }
  return resolved;
}

export async function getApprovalRecord(requestId) {
  const filePath = resolveApprovalPath(requestId);
  const raw = JSON.parse(await readFile(filePath, "utf-8"));
  return ApprovalRecordSchema.parse(raw);
}

export async function decideApproval(
  requestId,
  decision,
  { decidedBy = "ops-lead", note = null } = {}
) {
  if (decision !== "approved" && decision !== "rejected") {
    throw new Error(`Invalid decision "${decision}". Use "approved" or "rejected".`);
  }

  const current = await getApprovalRecord(requestId);
  const updated = ApprovalRecordSchema.parse({
    ...current,
    status: decision,
    updatedAt: new Date().toISOString(),
    decidedBy,
    decisionNote: note,
  });

  const filePath = resolveApprovalPath(requestId);
  await writeFile(filePath, JSON.stringify(updated, null, 2), "utf-8");
  return updated;
}

export async function listApprovals() {
  try {
    const files = await readdir(APPROVALS_DIR);
    const items = [];
    for (const file of files.filter((f) => f.endsWith(".json")).sort()) {
      const raw = JSON.parse(await readFile(path.join(APPROVALS_DIR, file), "utf-8"));
      items.push(ApprovalRecordSchema.parse(raw));
    }
    return items;
  } catch {
    return [];
  }
}

// CLI smoke test
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gate = evaluateHitlGate({
    priority: "high",
    ownerTeam: "billing-ops",
    amountUsd: 640,
  });
  console.log("Gate evaluation:", gate);

  const created = await createApprovalCheckpoint({
    actionType: "refund_escalation",
    reasons: gate.reasons,
    payload: { invoiceId: "INV-8841", amountUsd: 640, ownerTeam: "billing-ops" },
  });
  console.log("Created checkpoint:", created.requestId, created.status);

  const approved = await decideApproval(created.requestId, "approved", {
    decidedBy: "elena-gomez",
    note: "Verified INV-8841 duplicate charge",
  });
  console.log("Updated checkpoint:", approved.requestId, approved.status, "by", approved.decidedBy);
}
