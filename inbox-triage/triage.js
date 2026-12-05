import { GoogleGenAI } from "@google/genai";
import { readFile } from "node:fs/promises";
import { TriageSchema, triageJsonSchema } from "./schema.js";
import { withRetry } from "./utils.js";

const ai = new GoogleGenAI({});

const SYSTEM_PROMPT = `
  You are an executive assistant triaging incoming work messages.
  Extract the priority, category, a 1-sentence summary, whether a reply is needed, and concrete action items.
  Today's date is ${new Date().toISOString().slice(0, 10)}. Resolve relative dates (like "Friday") to YYYY-MM-DD when possible; otherwise use null.
  `.trim();

export async function triageText(rawText) {
  if (!rawText || !rawText.trim()) {
    throw new Error("Input text is empty.");
  }

  const response = await withRetry(() =>
    ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: rawText,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        responseMimeType: "application/json",
        responseJsonSchema: triageJsonSchema,
      },
    }),
  );

  if (!response.text) {
    throw new Error("Model returned an empty response.");
  }

  const parsedJson = JSON.parse(response.text);
  const validation = TriageSchema.safeParse(parsedJson);

  if (!validation.success) {
    throw new Error(`Schema validation failed: ${validation.error.message}`);
  }

  return validation.data;
}

// Quick test
if (import.meta.url === `file://${process.argv[1]}`) {
  const samplePath = process.argv[2] || "./sample/01-bug.txt";
  const rawText = await readFile(samplePath, "utf-8");

  console.log(`Triaging ${samplePath}...\n`);
  const result = await triageText(rawText);
  console.log(JSON.stringify(result, null, 2));
}
