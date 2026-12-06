import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createOpsMcpServer } from "./server.js";

const PORT = Number(process.env.MCP_HTTP_PORT || 3001);
const HOST = process.env.MCP_HTTP_HOST || "127.0.0.1";
const MCP_HTTP_SECRET = process.env.MCP_HTTP_SECRET || "";
const MAX_BODY_BYTES = 64 * 1024;

function timingSafeSecretEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const digestA = createHash("sha256").update(provided, "utf-8").digest();
  const digestB = createHash("sha256").update(expected, "utf-8").digest();
  return timingSafeEqual(digestA, digestB);
}

function extractBearerOrHeaderSecret(req) {
  const headerSecret = req.headers["x-mcp-secret"];
  if (typeof headerSecret === "string") return headerSecret;
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim();
  }
  return "";
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return undefined;

  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Malformed JSON payload"), {
      statusCode: 400,
    });
  }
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

  if (MCP_HTTP_SECRET) {
    const provided = extractBearerOrHeaderSecret(req);
    if (!timingSafeSecretEqual(provided, MCP_HTTP_SECRET)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized MCP HTTP request." }));
      return;
    }
  }

  try {
    const parsedBody = req.method === "POST" ? await readJsonBody(req) : undefined;
    const server = createOpsMcpServer({
      name: "ops-copilot-mcp-http",
      version: "3.2.0",
    });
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
      const status = err?.statusCode || 400;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err?.message || "Bad MCP HTTP request" }));
    }
  }
});

httpServer.listen(PORT, HOST, () => {
  console.log(`ops-copilot MCP server listening on http://${HOST}:${PORT}/mcp`);
});
