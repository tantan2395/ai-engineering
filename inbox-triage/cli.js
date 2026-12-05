import { readdir, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { triageText } from "./triage.js";

const PRIORITY_RANK = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

async function getTargetFiles(targetPath) {
  const info = await stat(targetPath);
  if (info.isFile()) return [targetPath];

  const entries = await readdir(targetPath);
  return entries
    .filter((name) => name.endsWith(".txt"))
    .sort()
    .map((name) => path.join(targetPath, name));
}

async function main() {
  const arg = process.argv[2];

  if (arg === "--help" || arg === "-h") {
    console.log("Usage: npm run triage -- [file-or-folder-path]");
    console.log("Default: ./samples");
    return;
  }

  const inputPath = process.argv[2] || "./samples";
  const files = await getTargetFiles(inputPath);

  if (files.length === 0) {
    console.log(`No .txt files found in ${inputPath}`);
    return;
  }

  console.log(`Found ${files.length} file(s), Triaging...\n`);

  const results = [];
  const errors = [];

  for (const file of files) {
    try {
      const rawText = await readFile(file, "utf-8");
      const data = await triageText(rawText);
      results.push({ file: path.basename(file), ...data });
    } catch (err) {
      errors.push({ file: path.basename(file), error: err.message });
    }
  }

  results.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);

  if (results.length > 0) {
    console.table(
      results.map(
        ({ file, priority, category, requiresReply, actionItems }) => ({
          file,
          priority,
          category,
          reply: requiresReply ? "YES" : "NO",
          tasks: actionItems.length,
        }),
      ),
    );
  }

  if (errors.length > 0) {
    console.log("\nSkipped / Failed files:");
    console.table(errors);
  }

  await mkdir("./output", { recursive: true });
  const outPath = "./output/triage-report.json";
  await writeFile(outPath, JSON.stringify(results, null, 2), "utf-8");
  console.log(`\nSaved full report to ${outPath}`);
}

main();
