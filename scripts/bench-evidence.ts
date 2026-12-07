/**
 * Reproducible hot-path benchmark for evidence canonicalization and search.
 *
 * Run: npm run bench:evidence
 * Options: --warmup <n> --iterations <n> --json
 *
 * The same script can be copied to a base worktree to measure the pre-change
 * implementation, because it imports the source modules directly.
 */
import { cpus, totalmem, version as osVersion } from "node:os";
import { performance } from "node:perf_hooks";
import {
  canonicalizeEvidenceText,
  findEvidenceQuote,
} from "../src/shared/evidence.js";
import { findLiteralMatches } from "../src/shared/search.js";

interface Sample {
  name: string;
  page: string;
  quote: string;
  fuzzyQuote: string;
  iterations: number;
}

function asciiPage(chars: number): string {
  const sentence =
    "The quick brown fox jumps over the lazy dog near the river bank. ";
  return sentence.repeat(Math.ceil(chars / sentence.length)).slice(0, chars);
}

function mixedPage(chars: number): string {
  const sentence =
    "The café \u2014 \u201cquick\u201d brown fox jumps over the lazy dog\u2019s résumé. ";
  return sentence.repeat(Math.ceil(chars / sentence.length)).slice(0, chars);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * fraction) - 1
  );
  return sorted[index];
}

function time(run: () => void, warmup: number, iterations: number) {
  for (let index = 0; index < warmup; index += 1) run();
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const start = performance.now();
    run();
    samples.push(performance.now() - start);
  }
  return {
    medianMs: median(samples),
    p95Ms: percentile(samples, 0.95),
    samples,
  };
}

function argument(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const parsed = Number(process.argv[index + 1]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

const warmup = argument("--warmup", 3);
const defaultIterations = argument("--iterations", 15);
const json = process.argv.includes("--json");
const quote = "quick brown fox jumps over the lazy dog";
const samples: Sample[] = [
  {
    name: "ascii-100k",
    page: asciiPage(100_000),
    quote,
    fuzzyQuote: quote.replace("quick", "quikc"),
    iterations: defaultIterations,
  },
  {
    name: "ascii-1m",
    page: asciiPage(1_000_000),
    quote,
    fuzzyQuote: quote.replace("quick", "quikc"),
    iterations: defaultIterations,
  },
  {
    name: "ascii-5m",
    page: asciiPage(5_000_000),
    quote,
    fuzzyQuote: quote.replace("quick", "quikc"),
    iterations: Math.max(3, Math.floor(defaultIterations / 3)),
  },
  {
    name: "mixed-1m",
    page: mixedPage(1_000_000),
    quote: "brown fox jumps over the lazy dog",
    fuzzyQuote: "borwn fox jumps over the lazy dog",
    iterations: defaultIterations,
  },
];

const rows: Array<Record<string, string | number>> = [];
for (const sample of samples) {
  const operations = [
    {
      operation: "canonicalize",
      run: () => canonicalizeEvidenceText(sample.page),
    },
    {
      operation: "literal-search",
      run: () => findLiteralMatches(sample.page, { query: sample.quote }),
    },
    {
      operation: "evidence-exact",
      run: () => findEvidenceQuote(sample.page, { quote: sample.quote }),
    },
    {
      operation: "evidence-normalized",
      run: () =>
        findEvidenceQuote(sample.page, {
          quote: sample.quote.replace(/ /g, "  "),
        }),
    },
    {
      operation: "evidence-fuzzy",
      run: () =>
        findEvidenceQuote(sample.page, {
          quote: sample.fuzzyQuote,
        }),
    },
  ];
  for (const operation of operations) {
    const result = time(operation.run, warmup, sample.iterations);
    rows.push({
      page: sample.name,
      chars: sample.page.length,
      operation: operation.operation,
      iterations: sample.iterations,
      medianMs: Number(result.medianMs.toFixed(2)),
      p95Ms: Number(result.p95Ms.toFixed(2)),
    });
  }
}

const environment = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  os: osVersion(),
  cpu: cpus()[0]?.model ?? "unknown",
  logicalCpus: cpus().length,
  memoryGiB: Number((totalmem() / 1024 ** 3).toFixed(1)),
  warmup,
  defaultIterations,
  input: {
    ascii: "repeated 70-character ASCII sentence",
    mixed: "repeated sentence with accented Latin, curly quotes, em dash and apostrophe",
    quote: "quick brown fox jumps over the lazy dog",
  },
};

if (json) {
  console.log(JSON.stringify({ environment, rows }, null, 2));
} else {
  console.log(
    `Node ${environment.node} | ${environment.platform}/${environment.arch} | ${environment.cpu} (${environment.logicalCpus} logical) | ${environment.memoryGiB} GiB RAM | OS ${environment.os}`
  );
  console.log(
    `warmup=${warmup}, iterations=${defaultIterations} (5m uses one third), times in ms`
  );
  console.log("");
  console.log("| Page | Chars | Operation | Iterations | Median | p95 |");
  console.log("| --- | ---: | --- | ---: | ---: | ---: |");
  for (const row of rows) {
    console.log(
      `| ${row.page} | ${row.chars} | ${row.operation} | ${row.iterations} | ${row.medianMs} | ${row.p95Ms} |`
    );
  }
}
