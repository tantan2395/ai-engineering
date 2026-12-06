import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { searchPlaybook } from "../rag.js";
import { lookupOwner } from "../tools.js";
import {
  evaluateToolCall,
  SearchPlaybookArgsSchema,
  LookupOwnerArgsSchema,
} from "./firewall.js";

const FALLBACK_SOP = {
  id: "SOP-00",
  title: "SOP-00: General & Uncategorized Inquiries",
  score: 0,
  content: `## SOP-00: General & Uncategorized Inquiries
- Priority: Classify as \`low\`.
- Owner Team: \`support-tier1\`.
- Reply Rule: Politely acknowledge the message, confirm it has been routed to Tier 1 Support for manual review, and ask for any clarifying details if needed.`,
};

function formatFirewallBlock(verdict) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            blocked: true,
            code: verdict.code,
            reason: verdict.reason,
          },
          null,
          2,
        ),
      },
    ],
    isError: true,
  };
}

function formatJsonResult(payload) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function createOpsMcpServer({
  name = "ops-copilot-mcp",
  version = "3.2.0",
} = {}) {
  const server = new McpServer({ name, version });

  server.registerTool(
    "search_playbook",
    {
      description:
        "Search the company SOP playbook for triage priority rules, SLAs, owner teams, and reply policies.",
      inputSchema: SearchPlaybookArgsSchema,
    },
    async ({ query, topK }) => {
      const verdict = evaluateToolCall("search_playbook", { query, topK });
      if (!verdict.allowed) {
        return formatFirewallBlock(verdict);
      }

      const hits = await searchPlaybook(verdict.args.query, verdict.args.topK);
      if (hits.length === 0) {
        return formatJsonResult({
          results: [FALLBACK_SOP],
          noMatch: true,
          note: "No specific SOP matched. Call lookup_owner for 'support-tier1' and stop searching.",
        });
      }

      return formatJsonResult({ results: hits, noMatch: false });
    },
  );

  server.registerTool(
    "lookup_owner",
    {
      description:
        "Look up the on-call lead, Slack channel, and escalation email for an allowlisted owner team.",
      inputSchema: LookupOwnerArgsSchema,
    },
    async ({ team }) => {
      const verdict = evaluateToolCall("lookup_owner", { team });
      if (!verdict.allowed) {
        return formatFirewallBlock(verdict);
      }

      return formatJsonResult(lookupOwner(verdict.args.team));
    },
  );

  return server;
}

async function main() {
  const server = createOpsMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // IMPORTANT: Never write logs to stdout over StdioServerTransport; use stderr if needed.
  console.error("ops-copilot MCP server running on stdio...");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch((err) => {
    console.error("MCP server failed to start:", err);
    process.exit(1);
  });
}
