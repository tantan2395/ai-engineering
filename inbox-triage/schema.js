import { z } from "zod";

export const ActionItemSchema = z.object({
  task: z.string().describe("Specific, actionable next step."),
  owner: z.string().nullable().describe("Person responsible, or null if unspecified."),
  dueDate: z.string().nullable().describe("Due date in YYYY-MM-DD format, or null if none mentioned.")
});

export const TriageSchema = z.object({
  priority: z.enum(["low", "medium", "high", "urgent"]),
  category: z.enum(["bug_report", "meeting_notes", "sales_spam", "general"]),
  summary: z.string().describe("A concise 1-sentence summary of the message."),
  requiresReply: z.boolean().describe("True if the sender is waiting on a response."),
  actionItems: z.array(ActionItemSchema).describe("Extracted tasks, or an empty array if none.")
});

export const triageJsonSchema = z.toJSONSchema(TriageSchema);
