import { z } from "zod";
import { pathToFileURL } from "node:url";

export const ALLOWED_TEAMS = new Set([
  "platform-eng",
  "security-ops",
  "billing-ops",
  "product-mgmt",
  "support-tier2",
  "support-tier1",
  "none",
]);

const MAX_QUERY_CHARS = 240;

export const SearchPlaybookArgsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(2)
      .max(MAX_QUERY_CHARS)
      .describe("Concise semantic or error-code search query."),
    topK: z
      .number()
      .int()
      .min(1)
      .max(3)
      .optional()
      .default(2)
      .describe("Number of SOPs to return (1-3)."),
  })
  .strict();

export const LookupOwnerArgsSchema = z
  .object({
    team: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .describe("Allowlisted team slug (e.g., 'billing-ops', 'platform-eng', 'support-tier1')."),
  })
  .strict();

function normalizeTeam(team) {
  return String(team || "").trim().toLowerCase();
}

function hasControlOrAngleBrackets(str) {
  return /[\u0000-\u001F\u007F<>]/.test(str);
}

export function evaluateToolCall(toolName, rawArgs = {}) {
  if (typeof toolName !== "string" || !toolName) {
    return {
      allowed: false,
      code: "INVALID_TOOL_NAME",
      reason: "Tool name is missing or invalid.",
      args: null,
    };
  }

  if (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return {
      allowed: false,
      code: "INVALID_ARGS_CONTAINER",
      reason: "Tool arguments must be a plain object.",
      args: null,
    };
  }

  if (toolName === "search_playbook") {
    const parsed = SearchPlaybookArgsSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        allowed: false,
        code: "SCHEMA_REJECTED",
        reason: `Invalid search_playbook arguments: ${parsed.error.issues[0]?.message || "schema mismatch"}`,
        args: null,
      };
    }

    if (hasControlOrAngleBrackets(parsed.data.query)) {
      return {
        allowed: false,
        code: "UNSAFE_QUERY_CHARS",
        reason: "Blocked control characters or XML/HTML angle brackets in search query.",
        args: null,
      };
    }

    return {
      allowed: true,
      code: "ALLOWED",
      reason: null,
      args: parsed.data,
    };
  }

  if (toolName === "lookup_owner") {
    const parsed = LookupOwnerArgsSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return {
        allowed: false,
        code: "SCHEMA_REJECTED",
        reason: `Invalid lookup_owner arguments: ${parsed.error.issues[0]?.message || "schema mismatch"}`,
        args: null,
      };
    }

    const normalizedTeam = normalizeTeam(parsed.data.team);
    if (!ALLOWED_TEAMS.has(normalizedTeam)) {
      return {
        allowed: false,
        code: "TEAM_NOT_ALLOWLISTED",
        reason: `Team "${normalizedTeam}" is not in the approved directory allowlist.`,
        args: null,
      };
    }

    return {
      allowed: true,
      code: "ALLOWED",
      reason: null,
      args: { team: normalizedTeam },
    };
  }

  return {
    allowed: false,
    code: "UNKNOWN_TOOL",
    reason: `Tool "${toolName}" is not permitted by the firewall.`,
    args: null,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("Allowed teams:", [...ALLOWED_TEAMS].join(", "));
}
