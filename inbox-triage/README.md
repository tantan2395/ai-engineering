# inbox-triage

A Node.js CLI tool that transforms unstructured text messages (bug reports, meeting notes, emails) into **schema-strict, validated JSON** using the Google Gemini API and Zod.

Built to demonstrate production AI engineering fundamentals: constrained decoding, runtime schema validation, relative date grounding, retry handling, and per-file error isolation.

## Features

- **Constrained Decoding:** Enforces strict JSON structure at generation time via `responseJsonSchema` converted directly from Zod (`z.toJSONSchema()`).
- **Defense-in-Depth Validation:** Re-validates every model response at runtime with `TriageSchema.safeParse()` before writing downstream output.
- **Relative Date Grounding:** Injects the current date into the system instruction so phrases like *"by Friday"* resolve to `YYYY-MM-DD`.
- **Batch & Single-File Modes:** Accepts either a directory of `.txt` files or a single file path, sorting results from `urgent` to `low`.
- **Fault Tolerance:** Fails fast on empty inputs, retries transient API errors, and isolates per-file failures without crashing the batch.

## Tech Stack

- **Runtime:** Node.js (ESM, v22+ recommended for `@google/genai` v3+; uses native `--env-file=.env`)
- **AI SDK:** [`@google/genai`](https://www.npmjs.com/package/@google/genai) (`gemini-3.5-flash-lite`)
- **Validation:** [`zod`](https://zod.dev/) (v4+ for native `z.toJSONSchema()`)

## Project Structure

```text
inbox-triage/
├── cli.js                  # Batch/single-file CLI entrypoint & table reporter
├── triage.js               # Gemini API client, retry wrapper, & Zod validation
├── schema.js               # Zod schema definitions & JSON Schema export
├── samples/                # Sample .txt inputs (bugs, meetings, spam, edge cases)
├── output/
│   └── triage-report.json  # Generated structured output
├── .env                    # API key (not committed)
└── package.json
```

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure your API key**
   Create a `.env` file in the project root with a key from Google AI Studio:
   ```env
   GEMINI_API_KEY=your_api_key_here
   ```

3. **Run the CLI**
   ```bash
   # Triage all .txt files in ./samples (default)
   npm run triage

   # Triage a single file or custom folder
   npm run triage -- samples/02-meeting.txt

   # View CLI usage
   npm run triage -- --help
   ```

## Example Output

**Terminal Summary:**
```text
Found 5 file(s), Triaging...

┌─────────┬────────────────────┬──────────┬─────────────────┬───────┬───────┐
│ (index) │ file               │ priority │ category        │ reply │ tasks │
├─────────┼────────────────────┼──────────┼─────────────────┼───────┼───────┤
│ 0       │ '01-bug.txt'       │ 'urgent' │ 'bug_report'    │ 'YES' │ 1     │
│ 1       │ '02-meeting.txt'   │ 'medium' │ 'meeting_notes' │ 'NO'  │ 2     │
│ 2       │ '03-spam.txt'      │ 'low'    │ 'sales_spam'    │ 'NO'  │ 0     │
│ 3       │ '05-ambiguous.txt' │ 'low'    │ 'general'       │ 'YES' │ 1     │
└─────────┴────────────────────┴──────────┴─────────────────┴───────┴───────┘

Skipped / Failed files:
┌─────────┬────────────────┬────────────────────────┐
│ (index) │ file           │ error                  │
├─────────┼────────────────┼────────────────────────┤
│ 0       │ '04-empty.txt' │ 'Input text is empty.' │
└─────────┴────────────────┴────────────────────────┘
```

**Structured JSON (`output/triage-report.json`):**
```json
{
  "file": "02-meeting.txt",
  "priority": "medium",
  "category": "meeting_notes",
  "summary": "The Q3 roadmap is approved, Alex will provide updated API docs by Friday, and someone needs to clean up the staging database next week.",
  "requiresReply": false,
  "actionItems": [
    {
      "task": "Send over the updated API docs",
      "owner": "Alex",
      "dueDate": "2026-12-11"
    },
    {
      "task": "Clean up the staging database",
      "owner": null,
      "dueDate": null
    }
  ]
}
```

## Roadmap

- [ ] Add controlled concurrency (`p-limit`) for larger batches
- [ ] Export a human-readable `output/daily-brief.md` digest
- [ ] Expose `triageText()` via a webhook and connect to **n8n** / **Make** for automated Slack alerts and Google Sheets task logging
