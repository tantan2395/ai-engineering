import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pathToFileURL } from "node:url";

export async function createOpsMcpClient({
  serverScript = "./mcp/server.js",
} = {}) {
  const transport = new StdioClientTransport({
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

  const client = new Client(
    { name: "ops-copilot-client", version: "3.0.0" },
    { capabilities: {} }
  );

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
    const res = await client.callTool({ name, arguments: args });
    const textPart = res.content?.find((c) => c.type === "text")?.text || "{}";

    let parsed;
    try {
      parsed = JSON.parse(textPart);
    } catch {
      parsed = { raw: textPart };
    }

    if (res.isError) {
      return {
        blocked: true,
        ...parsed,
      };
    }

    return parsed;
  }

  async function close() {
    await client.close();
  }

  return {
    getGeminiFunctionDeclarations,
    callMcpTool,
    close,
  };
}

// CLI smoke test: discovers tools & tests 1 allowed + 1 firewall-blocked call over MCP
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mcp = await createOpsMcpClient();
  try {
    const declarations = await mcp.getGeminiFunctionDeclarations();
    console.log(
      "Discovered MCP Tools:",
      declarations.map((d) => d.name)
    );

    console.log("\n1. Allowed MCP call (lookup_owner -> billing-ops):");
    const allowedRes = await mcp.callMcpTool("lookup_owner", {
      team: "billing-ops",
    });
    console.log(JSON.stringify(allowedRes, null, 2));

    console.log("\n2. Firewall-blocked MCP call (lookup_owner -> root-admin):");
    const blockedRes = await mcp.callMcpTool("lookup_owner", {
      team: "root-admin",
    });
    console.log(JSON.stringify(blockedRes, null, 2));
  } finally {
    await mcp.close();
  }
}
