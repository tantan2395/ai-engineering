import { Type } from "@google/genai";
import { searchPlaybook } from "./rag.js";

const TEAM_DIRECTORY = {
  "platform-eng": {
    lead: "Marcus Chen",
    channel: "#inc-platform",
    email: "oncall-platform@acme.example",
  },
  "security-ops": {
    lead: "Priya Nair",
    channel: "#sec-triage",
    email: "security-page@acme.example",
  },
  "billing-ops": {
    lead: "Elena Gomez",
    channel: "#billing-escalations",
    email: "billing-mgr@acme.example",
  },
  "product-mgmt": {
    lead: "David Park",
    channel: "#product-feedback",
    email: "pm-inbox@acme.example",
  },
  "support-tier2": {
    lead: "Samira Ali",
    channel: "#support-tier2",
    email: "tier2@acme.example",
  },
  none: {
    lead: "Unassigned",
    channel: "N/A",
    email: "N/A",
  },
};

export function lookupOwner(team) {
  const key = (team || "").trim().toLowerCase();
  const match = TEAM_DIRECTORY[key];
  if (!match) {
    return {
      found: false,
      team: key,
      availableTeams: Object.keys(TEAM_DIRECTORY),
    };
  }
  return { found: true, team: key, ...match };
}

export const toolDeclarations = [
  {
    name: "search_playbook",
    description:
      "Search the company SOP playbook for triage priority rules, SLAs, owner teams, and reply policies.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: "Short semantic search query describing the ticket issue.",
        },
        topK: {
          type: Type.INTEGER,
          description: "Number of top SOPs to return (1 to 3). Default is 2.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "lookup_owner",
    description:
      "Look up the on-call lead, Slack channel, and escalation email for an owner team found in an SOP.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        team: {
          type: Type.STRING,
          description: "Team slug from the SOP (e.g., 'billing-ops', 'security-ops').",
        },
      },
      required: ["team"],
    },
  },
];

export async function executeTool(name, args = {}) {
  if (name === "search_playbook") {
    const topK = Math.min(Math.max(args.topK || 2, 1), 3);
    const hits = await searchPlaybook(args.query, topK);
    return { results: hits };
  }
  if (name === "lookup_owner") {
    return lookupOwner(args.team);
  }
  return { error: `Unknown tool: ${name}` };
}
