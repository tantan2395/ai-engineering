import { pathToFileURL } from "node:url";
import { executeTool } from "./tools.js";

export function buildContextBlock({
  ticket = "",
  sops = [],
  owners = [],
  maxChars = 2200,
  includeTicket = true,
}) {
  // 1. Deduplicate SOPs by ID (keep highest relevance score)
  const uniqueSops = new Map();
  for (const sop of sops) {
    const existing = uniqueSops.get(sop.id);
    if (!existing || sop.score > existing.score) {
      uniqueSops.set(sop.id, sop);
    }
  }

  // 2. Sort by score and pack within character budget
  const sortedSops = [...uniqueSops.values()].sort((a, b) => b.score - a.score);
  const packedSops = [];
  let usedChars = 0;

  for (const sop of sortedSops) {
    const block = `[${sop.id} | score=${sop.score}]\n${sop.content}`;
    if (usedChars + block.length > maxChars) break;
    packedSops.push(block);
    usedChars += block.length;
  }

  // 3. Deduplicate looked-up owners
  const uniqueOwners = new Map();
  for (const owner of owners) {
    if (owner?.found) uniqueOwners.set(owner.team, owner);
  }

  const ownerLines = [...uniqueOwners.values()].map(
    (o) => `- ${o.team}: lead=${o.lead}, channel=${o.channel}, email=${o.email}`
  );

  // 4. Assemble cleanly delimited context block
  const sections = [
    "<PLAYBOOK_CONTEXT>",
    packedSops.length ? packedSops.join("\n\n") : "No SOPs retrieved.",
    "</PLAYBOOK_CONTEXT>",
    "",
    "<OWNER_DIRECTORY>",
    ownerLines.length ? ownerLines.join("\n") : "No owners looked up.",
    "</OWNER_DIRECTORY>",
  ];

  if (includeTicket && ticket) {
    sections.push("", "<INCOMING_TICKET>", ticket.trim(), "</INCOMING_TICKET>");
  }

  return sections.join("\n");
}

// CLI smoke test
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sampleTicket =
    "Hi, we were double-charged $640 last week and need a refund ASAP.";
  const { results } = await executeTool("search_playbook", {
    query: sampleTicket,
    topK: 2,
  });
  const owner = await executeTool("lookup_owner", { team: "billing-ops" });

  const assembled = buildContextBlock({
    ticket: sampleTicket,
    sops: results,
    owners: [owner],
  });

  console.log(assembled);
}
