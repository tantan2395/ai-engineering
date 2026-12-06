import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { pathToFileURL } from "node:url";
import {
  createTtlCache,
  makePlaybookCacheKey,
  makeOwnerCacheKey,
} from "../cache.js";
import { evaluateToolCall } from "./firewall.js";

export async function createOpsMcpClient({
  transportMode = process.env.MCP_TRANSPORT || "stdio",
  serverScript = "./mcp/server.js",
  serverUrl = process.env.MCP_HTTP_URL || "http://127.0.0.1:3001/mcp",
  httpSecret = process.env.MCP_HTTP_SECRET || "",
  cacheTtlMs = 120_000,
} = {}) {
  const toolCache = createTtlCache({
    defaultTtlMs: cacheTtlMs,
    maxEntries: 200,
  });

  let transport;
  if (transportMode === "http") {
    transport = new StreamableHTTPClientTransport(new URL(serverUrl), {
      ...(httpSecret
        ? { requestInit: { headers: { "x-mcp-secret": httpSecret } } }
        : {}),
    });
  } else {
    transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--env-file=.env", serverScript],
      stderr: "pipe",
    });

    if (transport.stderr) {
      transport.stderr.on("data", (chunk) => {
        const msg = chunk.toString().trim();
        if (msg && !msg.includes("running on stdio")) {
          console.error(`[mcp-server] ${msg}`);
        }
      });
    }
  }

  const client = new Client(
    { name: "ops-copilot-client", version: "3.2.0" },
    { capabilities: {} },
  );

  function getCacheKey(name, args = {}) {
    const verdict = evaluateToolCall(name, args);
    if (!verdict.allowed) return null;
    if (name === "search_playbook") {
      return makePlaybookCacheKey(verdict.args.query, verdict.args.topK ?? 2);
    }
    if (name === "lookup_owner") {
      return makeOwnerCacheKey(verdict.args.team);
    }
    return null;
  }

  await client.connect(transport);

  async function getGeminiFunctionDeclarations() {
    const { tools } = await client.listTools();
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description || "",
      parametersJsonSchema: tool.inputSchema,
    }));
  }

  async function callMcpTool(name, args = {}) {
    const cacheKey = getCacheKey(name, args);
    if (cacheKey) {
      const cached = toolCache.get(cacheKey);
      if (cached.hit) {
        return { ...cached.value, cacheHit: true };
      }
    }

    let res;
    try {
      res = await client.callTool({ name, arguments: args });
    } catch (err) {
      return {
        blocked: true,
        cacheHit: false,
        code: "MCP_CALL_ERROR",
        reason: err?.message || String(err),
      };
    }

    const textPart = res.content?.find((c) => c.type === "text")?.text || "{}";

    let parsed;
    try {
      parsed = JSON.parse(textPart);
    } catch {
      parsed = { raw: textPart };
    }

    if (res.isError) {
      let code = parsed.code;
      let reason = parsed.reason;
      if (!code && typeof parsed.raw === "string") {
        if (parsed.raw.includes("not found")) {
          code = "UNKNOWN_TOOL";
        } else if (
          parsed.raw.includes("Invalid arguments for tool") ||
          parsed.raw.includes("MCP error -32602")
        ) {
          code = "SCHEMA_REJECTED";
        } else {
          code = "MCP_TOOL_ERROR";
        }
        reason = reason || parsed.raw;
      }

      return {
        blocked: true,
        cacheHit: false,
        ...parsed,
        ...(code ? { code } : {}),
        ...(reason ? { reason } : {}),
      };
    }

    if (cacheKey) {
      toolCache.set(cacheKey, parsed);
    }

    return { ...parsed, cacheHit: false };
  }

  async function close() {
    await client.close();
  }

  return {
    transportMode,
    getGeminiFunctionDeclarations,
    callMcpTool,
    close,
  };
}

// CLI smoke test: supports both stdio (default) and MCP_TRANSPORT=http
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mcp = await createOpsMcpClient();
  try {
    console.log(`Connected via transport: ${mcp.transportMode}`);
    const declarations = await mcp.getGeminiFunctionDeclarations();
    console.log(
      "Discovered MCP Tools:",
      declarations.map((d) => d.name),
    );

    console.log("\n1. Allowed MCP call (lookup_owner -> billing-ops):");
    const allowedRes = await mcp.callMcpTool("lookup_owner", {
      team: "billing-ops",
    });
    console.log(JSON.stringify(allowedRes, null, 2));

    console.log("\n2. Cached MCP call (lookup_owner -> billing-ops):");
    const cachedRes = await mcp.callMcpTool("lookup_owner", {
      team: "billing-ops",
    });
    console.log(JSON.stringify(cachedRes, null, 2));

    console.log("\n3. Firewall-blocked MCP call (lookup_owner -> root-admin):");
    const blockedRes = await mcp.callMcpTool("lookup_owner", {
      team: "root-admin",
    });
    console.log(JSON.stringify(blockedRes, null, 2));
  } finally {
    await mcp.close();
  }
}
