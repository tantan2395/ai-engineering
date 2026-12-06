import { GoogleGenAI } from "@google/genai";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const ai = new GoogleGenAI({});
const EMBED_MODEL = "gemini-embedding-001";
const EMBED_DIMS = 768;
const INDEX_PATH = "./data/index.json";

// Keep hyphens & underscores intact so exact codes (ERR_502, REFUND-150) stay single tokens
function tokenize(text) {
  return text.toLowerCase().match(/[a-z0-9_-]+/g) || [];
}

function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// Pure-JS BM25 keyword scorer
function rankBm25(query, docs, k1 = 1.5, b = 0.75) {
  const queryTerms = tokenize(query);
  const tokenizedDocs = docs.map((d) => tokenize(d.content));
  const N = docs.length;
  const avgLen =
    tokenizedDocs.reduce((sum, tokens) => sum + tokens.length, 0) / N || 1;

  return docs
    .map((doc, idx) => {
      const tokens = tokenizedDocs[idx];
      const dl = tokens.length;
      let score = 0;

      for (const term of queryTerms) {
        const tf = tokens.filter((t) => t === term).length;
        if (tf === 0) continue;

        const df = tokenizedDocs.filter((dt) => dt.includes(term)).length;
        const idf = Math.log((N - df + 0.5) / (df + 0.5) + 1);
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgLen))));
      }

      return { id: doc.id, bm25Score: Number(score.toFixed(4)) };
    })
    .sort((a, b) => b.bm25Score - a.bm25Score);
}

// Reciprocal Rank Fusion (merges vector ranks + BM25 ranks)
function reciprocalRankFusion(vectorRanked, bm25Ranked, k = 60) {
  const scores = new Map();

  vectorRanked.forEach((item, rank) => {
    scores.set(item.id, (scores.get(item.id) || 0) + 2.5 / (k + rank + 1));
  });

  bm25Ranked.forEach((item, rank) => {
    // Only boost BM25 items that actually matched at least one keyword
    if (item.bm25Score > 0) {
      scores.set(item.id, (scores.get(item.id) || 0) + 1 / (k + rank + 1));
    }
  });

  return scores;
}

function parsePlaybookChunks(markdown) {
  return markdown
    .split(/^## /m)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [header] = block.split("\n");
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
    config: { taskType, outputDimensionality: EMBED_DIMS },
  });
  return res.embeddings[0].values;
}

let cachedIndex = null;

async function loadIndex() {
  if (!cachedIndex) {
    cachedIndex = JSON.parse(await readFile(INDEX_PATH, "utf-8"));
  }
  return cachedIndex;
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
  cachedIndex = indexed;
  console.log(`Indexed ${indexed.length} SOP chunks -> ${INDEX_PATH}`);
  return indexed;
}

export async function searchPlaybook(query, topK = 3, minVectorScore = 0.58) {
  const index = await loadIndex();
  const queryVec = await embedText(query, "RETRIEVAL_QUERY");

  const vectorRanked = index
    .map((chunk) => ({
      ...chunk,
      vectorScore: Number(cosineSimilarity(queryVec, chunk.embedding).toFixed(4)),
    }))
    .sort((a, b) => b.vectorScore - a.vectorScore);

  const bm25Ranked = rankBm25(query, index);
  const bm25Map = new Map(bm25Ranked.map((b) => [b.id, b.bm25Score]));
  const rrfScores = reciprocalRankFusion(vectorRanked, bm25Ranked);

  return vectorRanked
    .filter((chunk) => chunk.vectorScore >= minVectorScore)
    .map((chunk) => ({
      id: chunk.id,
      title: chunk.title,
      content: chunk.content,
      vectorScore: chunk.vectorScore,
      bm25Score: bm25Map.get(chunk.id) || 0,
      score: Number((rrfScores.get(chunk.id) || 0).toFixed(4)),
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
    const query = arg || "Getting ERR_502 on checkout";
    const hits = await searchPlaybook(query, 3);
    console.log(`Query: "${query}"\n`);
    console.table(
      hits.map(({ id, vectorScore, bm25Score, score }) => ({
        id,
        vector: vectorScore,
        bm25: bm25Score,
        rrfScore: score,
      }))
    );
  }
}
