import { z } from "zod";

export const TriageResultSchema = z.object({
  priority: z.enum(["low", "medium", "high", "urgent"]),
  ownerTeam: z
    .string()
    .describe("Owner team slug from the SOP (e.g., 'billing-ops', 'none')."),
  ownerLead: z
    .string()
    .describe("Lead name from OWNER_DIRECTORY, or 'Unassigned' if none."),
  citedSops: z
    .array(z.string())
    .describe("SOP IDs actually used to make this decision (e.g., ['SOP-03'])."),
  requiresReply: z.boolean(),
  summary: z.string().describe("1-sentence summary of the ticket."),
  draftReply: z
    .string()
    .describe(
      "Polite, policy-compliant reply following the SOP Reply Rule, or empty string '' if requiresReply is false."
    ),
});

export const triageResultJsonSchema = z.toJSONSchema(TriageResultSchema);
