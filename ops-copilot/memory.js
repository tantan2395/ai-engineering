import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { selectRoute } from "./router.js";

const ai = new GoogleGenAI({});
const MEMORY_DIR = path.resolve("./memory");
const SAFE_USER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_LIST_ITEMS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ISSUE_TTL_MS = 30 * DAY_MS;      // past issues expire after 30 days
const DEFAULT_PREFERENCE_TTL_MS = 90 * DAY_MS; // preferences expire after 90 days

const TimedItemSchema = z.object({
  text: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
});

export const UserProfileSchema = z.object({
  userId: z.string(),
  name: z.string().nullable().default(null),
  orgId: z.string().nullable().default(null),
  tier: z.enum(["free", "pro", "enterprise"]).nullable().default(null),
  fieldUpdatedAt: z
    .object({
      name: z.string().optional(),
      orgId: z.string().optional(),
      tier: z.string().optional(),
    })
    .default({}),
  preferences: z.array(TimedItemSchema).default([]),
  pastIssues: z.array(TimedItemSchema).default([]),
  updatedAt: z.string(),
});

const MemoryPatchSchema = z.object({
  name: z.string().nullable().describe("Customer's name if stated, else null."),
  orgId: z.string().nullable().describe("Organization or workspace ID (e.g., ORG-772) if stated, else null."),
  tier: z.enum(["free", "pro", "enterprise"]).nullable().describe("Plan tier if stated, else null."),
  newPreferences: z.array(z.string()).describe("Durable communication preferences (e.g., 'Prefers concise replies')."),
  newIssues: z.array(z.string()).describe("Short 1-line summary of a concrete issue/ticket raised in this turn."),
  resolvedIssueKeywords: z
    .array(z.string())
    .describe("Keywords of any previously reported issue explicitly confirmed resolved in this turn."),
});

const memoryPatchJsonSchema = z.toJSONSchema(MemoryPatchSchema);

function normalizeText(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Detect semantic conflicts (e.g., "Prefers detailed replies" supersedes "Prefers brief replies")
function isConflictingPreference(existingText, incomingText) {
  const a = normalizeText(existingText);
  const b = normalizeText(incomingText);
  if (a === b) return true;

  const conflictPairs = [
    ["brief", "detailed"],
    ["concise", "detailed"],
    ["email", "slack"],
  ];
  return conflictPairs.some(
    ([x, y]) => (a.includes(x) && b.includes(y)) || (a.includes(y) && b.includes(x))
  );
}

/**
 * Purges expired entries and normalizes legacy string entries if migrating from v2.
 */
export function pruneExpiredMemory(profile, nowMs = Date.now()) {
  const migrateList = (items = [], fallbackTtlMs) =>
    items
      .map((item) => {
        if (typeof item === "string") {
          return {
            text: item,
            updatedAt: new Date(nowMs).toISOString(),
            expiresAt: new Date(nowMs + fallbackTtlMs).toISOString(),
          };
        }
        return item;
      })
      .filter((item) => Date.parse(item.expiresAt) > nowMs);

  return {
    ...profile,
    preferences: migrateList(profile.preferences, DEFAULT_PREFERENCE_TTL_MS),
    pastIssues: migrateList(profile.pastIssues, DEFAULT_ISSUE_TTL_MS),
  };
}

function resolveMemoryPath(userId) {
  if (
    typeof userId !== "string" ||
    userId.includes("..") ||
    !SAFE_USER_ID_RE.test(userId)
  ) {
    throw new Error(`Invalid userId "${userId}"`);
  }
  const resolved = path.resolve(MEMORY_DIR, `${userId}.json`);
  if (!resolved.startsWith(MEMORY_DIR + path.sep)) {
    throw new Error(`Invalid memory path for userId "${userId}"`);
  }
  return resolved;
}

export async function loadMemory(userId, { nowMs = Date.now() } = {}) {
  const filePath = resolveMemoryPath(userId);
  try {
    const raw = JSON.parse(await readFile(filePath, "utf-8"));
    const pruned = pruneExpiredMemory(raw, nowMs);
    return UserProfileSchema.parse(pruned);
  } catch {
    return UserProfileSchema.parse({
      userId,
      updatedAt: new Date(nowMs).toISOString(),
    });
  }
}

export async function saveMemory(profile) {
  await mkdir(MEMORY_DIR, { recursive: true });
  const filePath = resolveMemoryPath(profile.userId);
  await writeFile(filePath, JSON.stringify(profile, null, 2), "utf-8");
  return profile;
}

export function applyMemoryPatch(
  profile,
  patch,
  {
    nowMs = Date.now(),
    issueTtlMs = DEFAULT_ISSUE_TTL_MS,
    preferenceTtlMs = DEFAULT_PREFERENCE_TTL_MS,
  } = {}
) {
  const nowIso = new Date(nowMs).toISOString();
  const clean = pruneExpiredMemory(profile, nowMs);
  const fieldUpdatedAt = { ...(clean.fieldUpdatedAt || {}) };

  // Latest explicit value wins for scalar profile fields
  for (const field of ["name", "orgId", "tier"]) {
    if (patch[field] && patch[field] !== clean[field]) {
      clean[field] = patch[field];
      fieldUpdatedAt[field] = nowIso;
    }
  }

  // Merge preferences with conflict replacement + TTL refresh
  let preferences = [...clean.preferences];
  for (const rawPref of patch.newPreferences || []) {
    const text = rawPref.trim();
    if (!text) continue;
    preferences = preferences.filter((p) => !isConflictingPreference(p.text, text));
    preferences.push({
      text,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + preferenceTtlMs).toISOString(),
    });
  }

  // Remove resolved issues, then merge/refresh active issues with TTL
  const resolvedTokens = (patch.resolvedIssueKeywords || []).map(normalizeText).filter(Boolean);
  let pastIssues = clean.pastIssues.filter(
    (issue) => !resolvedTokens.some((kw) => normalizeText(issue.text).includes(kw))
  );

  for (const rawIssue of patch.newIssues || []) {
    const text = rawIssue.trim();
    if (!text) continue;
    const norm = normalizeText(text);
    pastIssues = pastIssues.filter((i) => normalizeText(i.text) !== norm);
    pastIssues.push({
      text,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + issueTtlMs).toISOString(),
    });
  }

  return UserProfileSchema.parse({
    ...clean,
    fieldUpdatedAt,
    preferences: preferences.slice(-MAX_LIST_ITEMS),
    pastIssues: pastIssues.slice(-MAX_LIST_ITEMS),
    updatedAt: nowIso,
  });
}

export async function updateMemoryFromTurn(
  userId,
  userText,
  assistantText,
  tracerOrOpts = null,
) {
  const current = await loadMemory(userId);
  const route = selectRoute("memory", { text: userText });

  const isTracer = typeof tracerOrOpts?.span === "function";
  const tracer = isTracer ? tracerOrOpts : tracerOrOpts?.tracer ?? null;
  const onUsage = !isTracer ? tracerOrOpts?.onUsage ?? null : null;

  const extract = async (recordUsage) => {
    const res = await ai.models.generateContent({
      model: route.model,
      contents: `Existing profile:\n${JSON.stringify(current)}\n\nLatest turn:\nUser: ${userText}\nAssistant: ${assistantText}`,
      config: {
        systemInstruction:
          "Extract only explicit durable customer facts, preferences, new issues, or resolved issue keywords. Do not invent facts.",
        maxOutputTokens: route.maxOutputTokens,
        responseMimeType: "application/json",
        responseJsonSchema: memoryPatchJsonSchema,
      },
    });
    if (recordUsage) recordUsage(res.usageMetadata, route.model);
    return MemoryPatchSchema.parse(JSON.parse(res.text));
  };

  const patch = tracer
    ? await tracer.span("memory_extract", extract, { model: route.model })
    : await extract(onUsage);

  const updated = applyMemoryPatch(current, patch);
  return saveMemory(updated);
}

export function formatMemoryBlock(profile) {
  const clean = pruneExpiredMemory(profile);
  const lines = [`User ID: ${clean.userId}`];
  if (clean.name) lines.push(`Name: ${clean.name}`);
  if (clean.orgId) lines.push(`Org ID: ${clean.orgId}`);
  if (clean.tier) lines.push(`Plan Tier: ${clean.tier}`);
  if (clean.preferences.length > 0) {
    lines.push(`Preferences: ${clean.preferences.map((p) => p.text).join("; ")}`);
  }
  if (clean.pastIssues.length > 0) {
    lines.push(`Active Past Issues: ${clean.pastIssues.map((i) => i.text).join("; ")}`);
  }
  return `<USER_MEMORY>\n${lines.join("\n")}\n</USER_MEMORY>`;
}

// CLI smoke test (verifies conflict superseding + TTL expiry without burning API tokens)
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseTime = Date.now();
  let profile = await loadMemory("test-hygiene", { nowMs: baseTime });

  // 1. Initial facts: pro tier, brief preference, short-TTL issue (1 second)
  profile = applyMemoryPatch(
    profile,
    {
      name: "Alice",
      orgId: "ORG-772",
      tier: "pro",
      newPreferences: ["Prefers brief replies"],
      newIssues: ["Double-charged $640 on INV-8841"],
      resolvedIssueKeywords: [],
    },
    { nowMs: baseTime, issueTtlMs: 1_000 }
  );

  // 2. Conflicting update: upgraded to enterprise + prefers detailed replies
  profile = applyMemoryPatch(
    profile,
    {
      name: null,
      orgId: null,
      tier: "enterprise",
      newPreferences: ["Prefers detailed technical replies"],
      newIssues: [],
      resolvedIssueKeywords: [],
    },
    { nowMs: baseTime + 200 }
  );

  console.log("Before issue TTL expiry:\n" + formatMemoryBlock(profile));

  // 3. Advance clock past 1_000ms issue TTL -> expired issue is automatically pruned
  const afterExpiry = pruneExpiredMemory(profile, baseTime + 1_500);
  console.log("\nAfter issue TTL expiry:\n" + formatMemoryBlock(afterExpiry));
}
