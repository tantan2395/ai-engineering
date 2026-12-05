# triage-agent

A **playbook-grounded, agentic support triage CLI** built from scratch in pure Node.js (ESM) with zero external frameworks or vector databases.

Designed as an evolution of [`inbox-triage`](../inbox-triage), this project demonstrates four core production AI engineering pillars working together in a clean, inspectable codebase: **Local RAG & Embeddings**, **Explicit Context Programming**, **Bounded Agentic Tool Loops**, and **Hybrid Regression Evals**.

---

## Architecture

`triage-agent` uses a **two-phase agentic pipeline** that separates autonomous tool use from schema-strict output generation:

```text
Incoming Ticket
      │
      ▼
┌──────────────────────────────────────────────────────────┐
│ Phase A: Bounded Research Agent (MAX_TURNS = 4)          │
│  • Model: gemini-3.5-flash-lite                          │
│  • Autonomously calls search_playbook() & lookup_owner() │
│  • Stops early when sufficient context is gathered       │
└─────────────────────────┬────────────────────────────────┘
                          │ Collected SOPs + Owner Records
                          ▼
┌──────────────────────────────────────────────────────────┐
│ Context Programmer (context.js)                          │
│  • Deduplicates SOPs by ID (keeps highest cosine score)  │
│  • Enforces character budget (maxChars = 2200)           │
│  • Wraps policy, directory, & ticket in XML delimiters   │
└─────────────────────────┬────────────────────────────────┘
                          │ Budgeted Context Block
                          ▼
┌──────────────────────────────────────────────────────────┐
│ Phase B: Schema-Strict Synthesis                         │
│  • Constrained decoding via responseJsonSchema (Zod)     │
│  • Runtime validation via TriageResultSchema.safeParse() │
│  • Outputs priority, owner, cited SOPs, & draft reply    │
└──────────────────────────────────────────────────────────┘

```

---

## Core Engineering Pillars

### 1. Zero-DB RAG & Semantic Search (`rag.js`)

* Parses `playbook/sops.md` by `## SOP-XX` headings so every policy stays semantically self-contained.
* Embeds chunks with `gemini-embedding-001` (768 dimensions) using asymmetric task types (`RETRIEVAL_DOCUMENT` at index time, `RETRIEVAL_QUERY` at search time).
* Stores vectors locally in `data/index.json` and ranks matches using a pure JavaScript cosine similarity function.

### 2. Explicit Context Programming (`context.js`)

* Rather than stuffing raw tool outputs or an entire company handbook into a system prompt, `buildContextBlock()` programmatically assembles per-ticket context.
* Deduplicates repeated tool retrievals, sorts by cosine similarity score, enforces a strict character budget, and isolates trusted rules (`<PLAYBOOK_CONTEXT>`, `<OWNER_DIRECTORY>`) from untrusted user input (`<INCOMING_TICKET>`).

### 3. Bounded Agentic Loop & Schema-Strict Output (`agent.js`, `tools.js`, `schema.js`)

* Gives `gemini-3.5-flash-lite` two executable tools: `search_playbook(query, topK)` and `lookup_owner(team)`.
* Enforces a hard `MAX_TURNS = 4` loop guard and records a full tool-call `trace` for observability.
* Converts a Zod schema (`TriageResultSchema`) natively via `z.toJSONSchema()` for constrained decoding, then re-validates every response at runtime with `.safeParse()`.

### 4. Hybrid Regression Eval Harness (`evals/run-evals.js`, `evals/golden.json`)

* Grades the agent against a 6-ticket golden dataset covering refunds, XSS security reports, P0 outages, enterprise feature requests, SSO lockouts, and cold sales pitches.
* **Layer 1 — Deterministic Assertions:** Verifies exact `priority`, `ownerTeam`, `requiresReply`, and `citedSops`.
* **Layer 2 — LLM-as-a-Judge:** Uses a schema-strict `gemini-3.5-flash-lite` evaluator to verify that `draftReply` obeys the SOP's Reply Rule without hallucinating ETAs or unauthorized promises.
* **Rate-Limit Resilience:** Includes pacing and automatic `429 RESOURCE_EXHAUSTED` retry handling for Free Tier quotas.

---

## Tech Stack

* **Runtime:** Node.js v22+ (ES Modules, native `--env-file=.env`)
* **AI SDK:** [`@google/genai`](https://www.npmjs.com/package/@google/genai)
* **Models:** `gemini-3.5-flash-lite` (agent, synthesis, & LLM judge) + `gemini-embedding-001` (768-dim embeddings)
* **Validation:** [`zod`](https://zod.dev/) v4+ (native `z.toJSONSchema()` & runtime `safeParse()`)

---

## Project Structure

```text
triage-agent/
├── playbook/
│   └── sops.md             # 6-rule Team Playbook & Escalation SOPs (SOP-01 to SOP-06)
├── data/
│   └── index.json          # Generated local vector index (768-dim embeddings)
├── evals/
│   ├── golden.json         # 6 golden test tickets with expected fields & reply rubrics
│   └── run-evals.js        # Hybrid eval runner (deterministic + LLM-as-a-Judge + 429 retry)
├── rag.js                  # Playbook chunker, embedding indexer, & cosine similarity search
├── tools.js                # Gemini tool declarations, mock team directory, & tool router
├── context.js              # Context programmer (dedup, char budget, XML delimiters)
├── schema.js               # Zod output schema & JSON Schema export
├── agent.js                # Bounded tool-calling loop + schema-strict synthesis CLI
├── .env                    # GEMINI_API_KEY (not committed)
└── package.json

```

---

## Quick Start

### 1. Install dependencies

```bash
npm install

```

### 2. Configure your API key

Create a `.env` file in the project root:

```env
GEMINI_API_KEY=your_api_key_here

```

### 3. Build the local vector index

```bash
node --env-file=.env rag.js build

```

### 4. Run the triage agent on a ticket

*(Tip: Use single quotes in Bash when a ticket contains `$` amounts so the shell doesn't expand them as variables.)*

```bash
node --env-file=.env agent.js 'We were double-charged $640 last week and need a refund ASAP.'
node --env-file=.env agent.js 'Hey! Want to 10x your outbound pipeline with our AI SDR? Free 15 min demo?'

```

### 5. Run the 6-ticket eval suite

```bash
node --env-file=.env evals/run-evals.js

```

---

## Example Output

### Agent Run (`agent.js`)

```text
Ticket: "We were double-charged $640 last week and need a refund ASAP."

Tool Trace:
┌─────────┬──────┬──────────────────┬────────────────────────────────────────────────────────┐
│ (index) │ turn │ tool             │ args                                                   │
├─────────┼──────┼──────────────────┼────────────────────────────────────────────────────────┤
│ 0       │ 1    │ 'search_playbook'│ '{"query":"double-charged refund billing dispute"}'    │
│ 1       │ 2    │ 'lookup_owner'   │ '{"team":"billing-ops"}'                               │
└─────────┴──────┴──────────────────┴────────────────────────────────────────────────────────┘

Validated Output:
{
  "priority": "high",
  "ownerTeam": "billing-ops",
  "ownerLead": "Elena Gomez",
  "citedSops": ["SOP-03"],
  "requiresReply": true,
  "summary": "Customer is requesting a refund for a $640 double-charge from last week.",
  "draftReply": "Because this refund exceeds our $150 auto-approval threshold (within 30 days of purchase), it requires manager sign-off. Could you please share your Invoice ID so our billing team can review this?"
}

```

### Eval Scorecard (`evals/run-evals.js`)

```text
=== EVAL SCORECARD ===
┌─────────┬──────────────────────┬───────┬────────┬────────┬───────┐
│ (index) │ id                   │ turns │ det    │ judge  │ notes │
├─────────┼──────────────────────┼───────┼────────┼────────┼───────┤
│ 0       │ 'T1-high-refund'     │ 2     │ 'PASS' │ 'PASS' │ 'OK'  │
│ 1       │ 'T2-security-xss'    │ 2     │ 'PASS' │ 'PASS' │ 'OK'  │
│ 2       │ 'T3-outage-p0'       │ 2     │ 'PASS' │ 'PASS' │ 'OK'  │
│ 3       │ 'T4-feature-renewal' │ 2     │ 'PASS' │ 'PASS' │ 'OK'  │
│ 4       │ 'T5-sso-lockout'     │ 2     │ 'PASS' │ 'PASS' │ 'OK'  │
│ 5       │ 'T6-cold-pitch'      │ 1     │ 'PASS' │ 'PASS' │ 'OK'  │
└─────────┴──────────────────────┴───────┴────────┴────────┴───────┘
Deterministic: 6/6 | LLM Judge: 6/6

```

---

## Roadmap

* [ ] Add adversarial test cases to `evals/golden.json` (multi-SOP conflicts & prompt injection attempts inside `<INCOMING_TICKET>`)
* [ ] Persist timestamped eval runs (`evals/results/<timestamp>.json`) with latency and token usage for regression diffing
* [ ] Expose `runTriageAgent()` behind a lightweight webhook connected to **n8n** or **Make** for live Slack/email routing
