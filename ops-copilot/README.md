# ops-copilot

A **production-grade, multimodal, stateful, and MCP-backed AI Support Copilot** built in pure Node.js (ESM) using the Google Gemini API, Model Context Protocol (`@modelcontextprotocol/sdk`), and Zod—with **zero external vector databases or orchestration frameworks**.

Developed across three progressive engineering sprints (`v1`–`v3`), `ops-copilot` unifies 11 core AI engineering pillars into a single inspectable architecture: **Span-Level Observability**, **Hybrid RAG (BM25 + Vectors + RRF)**, **Multimodal Attachment Ingestion**, **3-Layer Input/Output Guardrails**, **Persistent User Memory**, **Sliding-Window Context Compaction**, **Live Token Streaming with TTFT Tracking**, **Standalone MCP Server/Client**, and a **Code-Level Tool-Argument Firewall**.

---

## Architecture (`v1` → `v3`)

```text
Incoming Ticket / Interactive Chat (+ Optional Image/PDF Attachment)
      │
      ▼
┌──────────────────────────────────────────────────────────┐
│ 1. Multimodal Ingestion (ingest.js)                      │
│  • Extracts error codes, amounts, & summary via Zod      │
├──────────────────────────────────────────────────────────┤
│ 2. Defense-in-Depth Input Gates (guardrails/)            │
│  • Layer 1: Deterministic regex & invisible-char filter  │
│  • Layer 2: Schema-strict semantic injection classifier  │
├──────────────────────────────────────────────────────────┤
│ 3. Bounded Research Loop via MCP (mcp/client.js)         │
│  • Spawns mcp/server.js over StdioClientTransport        │
│  • Enforces Tool-Argument Firewall (mcp/firewall.js)     │
│  • Hybrid RAG (BM25 + Cosine Vectors + RRF + SOP-00)     │
├──────────────────────────────────────────────────────────┤
│ 4. Context Programming & Memory (context, memory, compactor)
│  • Injects <USER_MEMORY>, <CONVERSATION_SUMMARY>, & SOPs │
│  • Auto-compacts older turns to keep prompt tokens tight │
├──────────────────────────────────────────────────────────┤
│ 5. Synthesis / Live Token Streaming + Layer 3 Guard      │
│  • Batch JSON output (copilot.js) OR TTFT stream (chat.js) │
│  • Layer 3 scrubs PII & blocks canary/policy leaks       │
│  • Span-level latency, token, & USD cost trace (tracer.js)│
└──────────────────────────────────────────────────────────┘
```

---

## Core Engineering Pillars

### Sprint 1 (`v1`): Core Triage, Hybrid RAG, Multimodal & Observability
* **Span-Level Observability (`tracer.js`):** Wraps every guardrail, model turn, tool call, and compaction step to record millisecond latency, input/output token counts, and estimated USD spend—printing terminal tables and saving JSON traces to `traces/`.
* **Hybrid RAG (`rag.js`):** Combines lexical **BM25** keyword scoring (ideal for exact error codes like `ERR_502`) with **`gemini-embedding-001` cosine similarity** via **Reciprocal Rank Fusion (RRF)** and a minimum relevance threshold (`SOP-00` fallback for out-of-domain queries).
* **Multimodal Ingestion (`ingest.js`):** Reads PNG/JPEG screenshots or PDF receipts/invoices via `inlineData` and extracts structured fields (`errorCodes`, `invoiceId`, `amountUsd`, `summary`) into a strict Zod schema.
* **3-Layer Guardrails (`guardrails/`):** Stacks fast `$0` deterministic regex/delimiter rules (`input-rules.js`), a fail-closed semantic LLM classifier (`input-classifier.js`), and an output filter (`output-guard.js`) for PII redaction and canary-token leak detection.

### Sprint 2 (`v2`): Persistent Memory, Compaction & Live Streaming UX
* **Long-Term User Memory (`memory.js`):** Persists per-user profiles (`memory/<userId>.json`) across sessions (`name`, `orgId`, `tier`, `preferences`, `pastIssues`) using schema-strict fact extraction and bounded merging.
* **Sliding-Window Context Compaction (`compactor.js`):** Automatically summarizes older conversation turns into `<CONVERSATION_SUMMARY>` once raw history exceeds a threshold while preserving recent exchanges verbatim in `<RECENT_TURNS>`.
* **Live Token Streaming (`stream.js` & `chat.js`):** Streams replies word-by-word via `generateContentStream()` with transient `Thinking...` loading UX, **Time-to-First-Token (TTFT)** tracking, `maxOutputTokens` budget caps, and post-stream output sanitization.

### Sprint 3 (`v3`): Model Context Protocol (MCP) & Tool-Argument Firewall
* **Shared-Schema Tool-Argument Firewall (`mcp/firewall.js`):** Centralizes `.strict()` Zod argument schemas, team allowlists (`ALLOWED_TEAMS`), and control-character/angle-bracket sanitization so malformed or unauthorized tool arguments are rejected deterministically in code.
* **Standalone MCP Server & Client (`mcp/server.js`, `mcp/client.js`):** Exposes `search_playbook` and `lookup_owner` over `StdioServerTransport`, dynamically discovers tool schemas via `listTools()`, and fails closed on blocked tool calls without crashing the agent loop.

---

## Tech Stack

* **Runtime:** Node.js v22+ (ES Modules, native `--env-file=.env`, `node:readline/promises`)
* **AI SDK:** [`@google/genai`](https://www.npmjs.com/package/@google/genai) (`gemini-3.5-flash-lite`, `gemini-embedding-001`)
* **Protocol SDK:** [`@modelcontextprotocol/sdk`](https://www.npmjs.com/package/@modelcontextprotocol/sdk) (`McpServer`, `Client`, `StdioServerTransport`, `StdioClientTransport`)
* **Validation:** [`zod`](https://zod.dev/) v4+ (native `z.toJSONSchema()`, `.strict()`, and runtime `.safeParse()`)

---

## Project Structure

```text
ops-copilot/
├── playbook/
│   └── sops.md                     # Company SOP & escalation policies (SOP-01 to SOP-06)
├── data/
│   └── index.json                  # Local vector + BM25 playbook index
├── guardrails/
│   ├── input-rules.js              # Layer 1: Deterministic regex & invisible-char gate
│   ├── input-classifier.js         # Layer 2: Schema-strict semantic injection classifier
│   └── output-guard.js             # Layer 3: Canary leak blocker & PII redactor
├── mcp/
│   ├── firewall.js                 # Shared Zod tool schemas, allowlists, & argument firewall
│   ├── server.js                   # Standalone MCP server (stdio) wrapping RAG & directory tools
│   └── client.js                   # MCP client bridge & dynamic Gemini tool declaration loader
├── tests-mcp/
│   └── run-firewall-tests.js       # 7-case automated MCP & firewall boundary test suite
├── memory/                         # Per-user persistent JSON profiles (e.g., alice.json)
├── traces/                         # Saved span-level latency, token, & cost trace logs
├── rag.js                          # Hybrid RAG indexer & BM25 + vector RRF search
├── tools.js                        # Team directory & lookup helper
├── ingest.js                       # Multimodal image/PDF attachment extractor
├── context.js                      # Budgeted XML context block assembler
├── schema.js                       # Strict triage output Zod schema & JSON Schema export
├── tracer.js                       # Span timer, token counter, & USD cost reporter
├── memory.js                       # Persistent user profile loader & fact updater
├── compactor.js                    # Sliding-window conversation summarizer
├── stream.js                       # Token streaming engine with TTFT & post-stream guard
├── copilot.js                      # Single-ticket multimodal triage CLI (MCP-backed)
├── chat.js                         # Interactive multi-turn streaming chat CLI (MCP-backed)
├── .env                            # GEMINI_API_KEY (not committed)
└── package.json
```

---

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure API Key
Create a `.env` file in the project root:
```env
GEMINI_API_KEY=your_api_key_here
```

### 3. Build the Hybrid Playbook Index
```bash
node --env-file=.env rag.js build
```

### 4. Run Single-Ticket Batch Triage (`copilot.js`)
*(Tip: Use single quotes in Bash when passing `$` amounts.)*
```bash
# Text-only triage over live MCP
node --env-file=.env copilot.js 'Our checkout API is throwing ERR_502 for all users right now!'

# Multimodal triage with a screenshot or PDF invoice attachment
node --env-file=.env copilot.js 'Please review this charge' --attach ./samples/invoice.png
```

### 5. Run Interactive Multi-Turn Streaming Chat (`chat.js`)
```bash
node --env-file=.env chat.js --user alice
```
Inside the chat CLI:
* `/attach <file-path> <message>` — Attach an image or PDF mid-conversation
* `/memory` — Inspect the active user's persisted profile memory
* `/trace` — Print the live session span/token/cost trace table
* `/exit` — Close the MCP client cleanly and save the session trace to `./traces/`

### 6. Run the MCP & Tool-Argument Firewall Test Suite
```bash
node --env-file=.env tests-mcp/run-firewall-tests.js
```

---

## Verification Highlights

* **MCP & Tool-Argument Firewall Suite (`7/7 PASS`):**
  * `M1–M3 (ALLOW)`: Verifies Hybrid RAG (`SOP-01` retrieval for `ERR_502`), `SOP-00` out-of-domain fallback, and case-normalized team lookup (`BILLING-OPS` → `billing-ops`) over live `stdio` MCP.
  * `M4–M7 (BLOCK)`: Verifies deterministic blocking of XML/delimiter breakout (`UNSAFE_QUERY_CHARS`), unallowlisted team slugs (`TEAM_NOT_ALLOWLISTED`), smuggled extra arguments (`forceApprove`), and unregistered tool calls (`auto_approve_refund`).
* **End-to-End Observability:** Every CLI run and chat session outputs a per-span breakdown (`guardrail_l1`, `guardrail_l2`, `agent_turn_n`, `tool_*`, `stream_reply` / `synthesis`, `context_compaction`, `memory_update`) with exact token counts and USD cost estimates.

---

## Roadmap

* [ ] Expose `runOpsCopilot()` behind an HTTP webhook endpoint for live **n8n** / **Make** Slack & email routing
* [ ] Add an automated adversarial red-team eval suite testing indirect prompt injection inside attached PDFs/images
* [ ] Support HTTP/SSE MCP transport alongside `stdio` for multi-service deployments