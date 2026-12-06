import http from "node:http";
import { z } from "zod";
import { runOpsCopilot } from "./copilot.js";

const PORT = Number(process.env.WEBHOOK_PORT || 3002);
const HOST = process.env.WEBHOOK_HOST || "127.0.0.1";
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || ""; // optional shared token

// Default tool calls in webhook runs to your Streamable HTTP MCP server
if (!process.env.MCP_TRANSPORT) {
  process.env.MCP_TRANSPORT = "http";
}

const WebhookTicketSchema = z
  .object({
    ticket: z.string().trim().min(1).max(4000),
    attachmentPath: z.string().trim().min(1).optional().nullable(),
    source: z.string().trim().max(60).optional().default("webhook"),
    externalId: z.string().trim().max(120).optional().nullable(),
  })
  .strict();

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload, null, 2));
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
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
  if (!raw) {
    throw Object.assign(new Error("Empty JSON body"), { statusCode: 400 });
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Malformed JSON payload"), {
      statusCode: 400,
    });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(
    req.url || "/",
    `http://${req.headers.host || `${HOST}:${PORT}`}`,
  );

  // Health probe
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, {
      ok: true,
      service: "ops-copilot-webhook",
      mcpTransport: process.env.MCP_TRANSPORT,
    });
  }

  if (req.method !== "POST" || url.pathname !== "/webhook/ticket") {
    return sendJson(res, 404, {
      error: "Not found. Use POST /webhook/ticket or GET /health.",
    });
  }

  // Optional shared-secret check (x-webhook-secret header)
  if (WEBHOOK_SECRET) {
    const provided = req.headers["x-webhook-secret"];
    if (provided !== WEBHOOK_SECRET) {
      return sendJson(res, 401, { error: "Unauthorized webhook request." });
    }
  }

  try {
    const rawBody = await readJsonBody(req);
    const parsed = WebhookTicketSchema.safeParse(rawBody);

    if (!parsed.success) {
      return sendJson(res, 400, {
        ok: false,
        error: "Invalid webhook payload",
        issues: parsed.error.issues.map(
          (i) => `${i.path.join(".")}: ${i.message}`,
        ),
      });
    }

    const { ticket, attachmentPath, source, externalId } = parsed.data;
    console.log(
      `[webhook] Received event source=${source} externalId=${externalId || "none"}`,
    );

    const out = await runOpsCopilot(ticket, {
      attachmentPath: attachmentPath || null,
    });

    const tracePath = await out.tracer.save();
    const summary = out.tracer.getSummary();

    if (out.blocked) {
      return sendJson(res, 422, {
        ok: false,
        blocked: true,
        blockedBy: out.blockedBy,
        reason: out.reason,
        source,
        externalId: externalId || null,
        traceId: summary.runId,
        tracePath,
        totals: summary.totals,
      });
    }

    if (
      out.hitl?.requiresApproval &&
      out.hitl.checkpoint?.status === "pending"
    ) {
      return sendJson(res, 202, {
        ok: true,
        status: "pending_approval",
        blocked: false,
        source,
        externalId: externalId || null,
        hitl: {
          requestId: out.hitl.checkpoint.requestId,
          reasons: out.hitl.reasons,
          approvalStatus: out.hitl.checkpoint.status,
        },
        result: out.result,
        toolTrace: out.trace,
        traceId: summary.runId,
        tracePath,
        totals: summary.totals,
      });
    }

    return sendJson(res, 200, {
      ok: true,
      blocked: false,
      source,
      externalId: externalId || null,
      result: out.result,
      toolTrace: out.trace,
      traceId: summary.runId,
      tracePath,
      totals: summary.totals,
    });
  } catch (err) {
    const status = err?.statusCode || 500;
    console.error("[webhook] Error:", err);
    return sendJson(res, status, {
      ok: false,
      error: err?.message || "Internal webhook error",
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(
    `ops-copilot webhook listening on http://${HOST}:${PORT}/webhook/ticket (MCP_TRANSPORT=${process.env.MCP_TRANSPORT})`,
  );
});
