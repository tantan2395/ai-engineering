import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  evaluateToolCall,
  SearchPlaybookArgsSchema,
  LookupOwnerArgsSchema,
} from "./firewall.js";
import { searchPlaybook } from "../rag.js";
import { lookupOwner } from "../tools.js";

const PORT = Number(process.env.MCP_HTTP_PORT || 3001);
const HOST = process.env.MCP_HTTP_HOST || "127.0.0.1";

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
          2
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

function buildMcpServer() {
  const server = new McpServer({
    name: "ops-copilot-mcp-http",
    version: "3.2.0",
  });

  server.registerTool(
    "search_playbook",
    {
      description:
        "Search the company SOP playbook for triage priority rules, SLAs, owner teams, and reply policies.",
      inputSchema: SearchPlaybookArgsSchema.shape,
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
    }
  );

  server.registerTool(
    "lookup_owner",
    {
      description:
        "Look up the on-call lead, Slack channel, and escalation email for an allowlisted owner team.",
      inputSchema: LookupOwnerArgsSchema.shape,
    },
    async ({ team }) => {
      const verdict = evaluateToolCall("lookup_owner", { team });
      if (!verdict.allowed) {
        return formatFirewallBlock(verdict);
      }

      return formatJsonResult(lookupOwner(verdict.args.team));
    }
  );

  return server;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return undefined;
  return JSON.parse(raw);
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, transport: "streamable-http" }));
    return;
  }

  if (url.pathname !== "/mcp") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. Use /mcp or /health." }));
    return;
  }

  try {
    const parsedBody = req.method === "POST" ? await readJsonBody(req) : undefined;
    const server = buildMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless per-request mode
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (err) {
    console.error("[mcp-http-server] Request error:", err);
    if (!res.headersSent) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err?.message || "Bad MCP HTTP request" }));
    }
  }
});

httpServer.listen(PORT, HOST, () => {
  console.log(`ops-copilot MCP server listening on http://${HOST}:${PORT}/mcp`);
});
