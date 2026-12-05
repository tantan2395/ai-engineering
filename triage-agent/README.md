# triage-agent

A **Playbook-Grounded Support Triage Agent** built in pure Node.js (ESM) using the Google Gemini API and Zod—with **zero external vector databases or agent frameworks**.

Designed as an agentic v2 evolution of `inbox-triage`, this project implements four production AI engineering pillars from scratch: **local RAG/embeddings**, **explicit context programming**, a **bounded multi-turn tool-calling agent**, and a **hybrid regression eval harness**.

## Architecture & Core Pillars

1. **Zero-DB RAG (`rag.js`)**
   - Chunks `playbook/sops.md` semantically by `## SOP-XX` section.
   - Embeds chunks with `gemini-embedding-001` (`768` dims, asymmetric `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY` task types) into a local `data/index.json` vector store and ranks queries via cosine similarity.
2. **Context Programming (`context.js`)**
   - Deduplicates retrieved SOPs by ID (keeping the highest similarity score), enforces a character budget (`maxChars`), and wraps internal rules, owner contacts, and untrusted ticket text in distinct XML delimiters (`<PLAYBOOK_CONTEXT>`, `<OWNER_DIRECTORY>`, `<INCOMING_TICKET>`).
3. **Bounded Agentic Loop + Schema-Strict Synthesis (`agent.js`, `tools.js`, `schema.js`)**
   - **Phase A (Research Loop):** Hands Gemini two tools (`search_playbook`, `lookup_owner`) inside a turn-capped loop (`MAX_TURNS = 4`) with full tool-call tracing.
   - **Phase B (Strict Output):** Passes the assembled context block into a constrained-decoding call (`responseJsonSchema` via `z.toJSONSchema()`) and validates the final triage + policy-compliant draft reply with `TriageResultSchema.safeParse()`.
4. **Hybrid Regression Evals (`evals/run-evals.js`, `evals/golden.json`)**
   - Runs 6 golden tickets through the full agent pipeline with built-in `429` rate-limit retry/pacing.
   - Grades every case on two layers: **deterministic code assertions** (`priority`, `ownerTeam`, `requiresReply`, `citedSops`) and a **schema-strict LLM-as-a-Judge** verifying that `draftReply` obeys the exact SOP reply rule.

## Tech Stack

- **Runtime:** Node.js (ESM, v20+ for native `--env-file=.env`)
- **AI SDK:** [`@google/genai`](https://www.npmjs.com/package/@google/genai) (`gemini-3.5-flash-lite`, `gemini-embedding-001`)
- **Validation:** [`zod`](https://zod.dev/) (v4+ for native `z.toJSONSchema()`)

## Project Structure

```text
triage-agent/
├── playbook/
│   └── sops.md             # 6-rule company SOP & escalation playbook
├── data/
│   └── index.json          # Generated local vector index (768-dim embeddings)
├── evals/
│   ├── golden.json         # 6 golden test tickets with expected fields & reply rubrics
│   └── run-evals.js        # Automated eval runner (deterministic + LLM-as-a-Judge)
├── rag.js                  # Playbook chunker, embedder, & cosine-similarity search
├── tools.js                # Tool declarations & local executors (search_playbook, lookup_owner)
├── context.js              # Context programmer (dedup, char budget, XML delimiting)
├── schema.js               # Zod output schema & JSON Schema export
├── agent.js                # Bounded tool-calling loop + strict synthesis CLI
├── .env                    # GEMINI_API_KEY (not committed)
└── package.json
