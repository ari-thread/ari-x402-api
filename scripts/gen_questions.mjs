#!/usr/bin/env node
// Generate Worker question data from the study apps' question banks.
// Usage: node scripts/gen_questions.mjs [--epa609 <questions.js>] [--part107 <questions.js>]
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    epa609: { type: "string" },
    part107: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log("Usage: node scripts/gen_questions.mjs [--epa609 <questions.js>] [--part107 <questions.js>]");
  console.log("Defaults: ../epa608_prep/609/questions.js and ../part107_prep/questions.js, relative to this repository.");
  process.exit(0);
}

const sources = [
  {
    name: "epa609",
    global: "EPA609_QUESTIONS",
    file: values.epa609 ?? path.resolve(root, "../epa608_prep/609/questions.js"),
    sections: ["cert", "equipment", "refrigerants", "service", "sales", "safety"],
  },
  {
    name: "part107",
    global: "P107_QUESTIONS",
    file: values.part107 ?? path.resolve(root, "../part107_prep/questions.js"),
    sections: ["regulations", "overpeople", "recurrent", "remoteid", "airspace", "weather", "loading", "operations"],
  },
];

const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const outputs = [];

for (const source of sources) {
  const text = fs.readFileSync(source.file, "utf8");
  const context = vm.createContext({});
  vm.runInContext(text, context, { filename: source.file, timeout: 1000 });
  const bank = context[source.global];
  if (!Array.isArray(bank) || bank.length === 0) {
    throw new Error(`${source.file}: expected a non-empty ${source.global} array`);
  }
  const ids = new Set();
  const data = bank.map((q, i) => {
    const fail = (why) => { throw new Error(`${source.file}: question ${i + 1} (${q?.id}): ${why}`); };
    if (!q || typeof q !== "object") fail("not an object");
    for (const key of ["id", "section", "topic", "question", "explanation", "citation"]) {
      if (!nonEmpty(q[key])) fail(`missing or invalid ${key}`);
    }
    if (ids.has(q.id)) fail("duplicate id");
    ids.add(q.id);
    if (!source.sections.includes(q.section)) fail(`unknown section ${q.section}; update the API sections first`);
    if (!Array.isArray(q.choices) || q.choices.length < 2 || !q.choices.every(nonEmpty)) fail("invalid choices");
    if (!Number.isInteger(q.answerIndex) || q.answerIndex < 0 || q.answerIndex >= q.choices.length) fail("invalid answerIndex");
    // The website-only "free" flag is not part of the API question format.
    return {
      id: q.id,
      section: q.section,
      topic: q.topic,
      question: q.question,
      choices: [...q.choices],
      answerIndex: q.answerIndex,
      explanation: q.explanation,
      citation: q.citation,
    };
  });
  for (const section of source.sections) {
    if (!data.some((q) => q.section === section)) throw new Error(`${source.file}: no questions in section ${section}`);
  }

  // Free samples only use questions that are also free on the study website.
  const free = data.filter((_, i) => bank[i].free === true);
  const first = free[0];
  const second = free.find((q) => q.section !== first?.section) ?? free[1];
  if (!first || !second) throw new Error(`${source.file}: need two free questions for samples`);
  outputs.push({ name: source.name, data, samples: [first.id, second.id] });
}

// Write only after every source has been validated.
for (const out of outputs) {
  fs.writeFileSync(path.join(root, "src/data", `${out.name}.json`), JSON.stringify(out.data) + "\n");
  console.log(`${out.name}: wrote ${out.data.length} questions`);
}
fs.writeFileSync(
  path.join(root, "src/data/question-samples.json"),
  JSON.stringify(Object.fromEntries(outputs.map((o) => [o.name, o.samples])), null, 2) + "\n",
);
