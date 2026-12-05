import { GoogleGenAI } from "@google/genai";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const ai = new GoogleGenAI({});
const EMBED_MODEL = "gemini-embedding-001";
const EMBED_DIMS = 768;
const INDEX_PATH = "./data/index.json";

function cosineSimilarity(a, b) {
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function parsePlaybookChunks(markdown) {
  return markdown
    .split(/^## /m)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [header, ...rest] = block.split("\n");
      const idMatch = header.match(/^(SOP-\d+):/);
      return {
        id: idMatch ? idMatch[1] : "SOP-UNKNOWN",
        title: header.trim(),
        content: `## ${block}`,
      };
    });
}

async function embedText(text, taskType) {
  const res = await ai.models.embedContent({
    model: EMBED_MODEL,
    contents: text,
    config: {
      taskType,
      outputDimensionality: EMBED_DIMS,
    },
  });
  return res.embeddings[0].values;
}

export async function buildIndex(playbookPath = "./playbook/sops.md") {
  const md = await readFile(playbookPath, "utf-8");
  const chunks = parsePlaybookChunks(md);
  const indexed = [];

  for (const chunk of chunks) {
    const embedding = await embedText(chunk.content, "RETRIEVAL_DOCUMENT");
    indexed.push({ ...chunk, embedding });
  }

  await mkdir("./data", { recursive: true });
  await writeFile(INDEX_PATH, JSON.stringify(indexed, null, 2), "utf-8");
  console.log(`Indexed ${indexed.length} SOP chunks -> ${INDEX_PATH}`);
  return indexed;
}

export async function searchPlaybook(query, topK = 3) {
  const raw = await readFile(INDEX_PATH, "utf-8");
  const index = JSON.parse(raw);
  const queryVec = await embedText(query, "RETRIEVAL_QUERY");

  return index
    .map((chunk) => ({
      id: chunk.id,
      title: chunk.title,
      content: chunk.content,
      score: Number(cosineSimilarity(queryVec, chunk.embedding).toFixed(4)),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

// CLI test runner
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv[2];
  if (arg === "build") {
    await buildIndex();
  } else {
    const query = arg || "customer wants a $200 refund for last month";
    const hits = await searchPlaybook(query, 2);
    console.log(`Query: "${query}"\n`);
    console.table(hits.map(({ id, title, score }) => ({ id, title, score })));
  }
}
