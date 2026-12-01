#!/usr/bin/env node
/**
 * Standalone paired A/B benchmark record validator and summarizer.
 * No provider, browser, or project dependencies are required.
 *
 * Usage:
 *   node scripts/agent-browser-benchmark.mjs validate docs/context/agent-browser-benchmark-raw.json
 *   node scripts/agent-browser-benchmark.mjs summarize <input.json> [--out <summary.json>]
 */

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TASKS = [
  ["multi-source-research", "multi-source research"],
  ["product-comparison", "product comparison"],
  ["technical-documentation-investigation", "technical documentation investigation"],
  ["github-repository-investigation", "GitHub repository investigation"],
  ["specific-information-complex-page", "finding specific information on a complex page"],
  ["conflicting-sources", "comparing conflicting sources"],
  ["verified-quotations", "collecting and verifying quotations"],
  ["multi-tab-research", "multi-tab research"],
  ["dynamic-websites", "navigating dynamic websites"],
  ["organize-sources-zen-workspace", "organizing sources into a Zen workspace"],
].map(([id, name]) => ({ id, name }));

const CONDITIONS = ["A", "B"];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isNonNegativeInt = (value) => Number.isInteger(value) && value >= 0;
const isRatePair = (value) => isObject(value) && isNonNegativeInt(value.correct) && isNonNegativeInt(value.total) && value.correct <= value.total;

export function validate(input) {
  const errors = [];
  if (!isObject(input)) return ["root must be a JSON object"];
  if (input.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!isObject(input.metadata)) errors.push("metadata must be an object");
  const conditions = input.metadata?.conditions;
  if (!isObject(conditions)) errors.push("metadata.conditions must define A and B");
  else for (const key of CONDITIONS) {
    const spec = conditions[key];
    if (!isObject(spec)) errors.push(`metadata.conditions.${key} must be an object`);
    else for (const field of ["label", "model", "provider", "agent", "config", "surface", "commit", "os", "node", "zen", "client", "startingConditions"]) {
      if (!(field in spec)) errors.push(`metadata.conditions.${key}.${field} is required (use null when unavailable)`);
    }
  }
  if (!Array.isArray(input.tasks)) errors.push("tasks must be an array");
  else {
    const ids = new Set();
    for (const task of input.tasks) {
      if (!isObject(task) || typeof task.id !== "string" || typeof task.name !== "string") errors.push("each task must have string id and name");
      else {
        if (ids.has(task.id)) errors.push(`duplicate task id: ${task.id}`);
        ids.add(task.id);
      }
    }
  }
  if (!Array.isArray(input.records)) errors.push("records must be an array");
  else {
    const seen = new Set();
    const pairs = new Map();
    for (const [i, row] of input.records.entries()) {
      const at = `records[${i}]`;
      if (!isObject(row)) { errors.push(`${at} must be an object`); continue; }
      for (const field of ["trialId", "taskId", "condition"]) if (typeof row[field] !== "string") errors.push(`${at}.${field} must be a string`);
      if (!CONDITIONS.includes(row.condition)) errors.push(`${at}.condition must be A or B`);
      const key = `${row.trialId}/${row.taskId}/${row.condition}`;
      if (seen.has(key)) errors.push(`duplicate paired record: ${key}`);
      seen.add(key);
      const pairKey = `${row.trialId}/${row.taskId}`;
      pairs.set(pairKey, [...(pairs.get(pairKey) ?? []), row.condition]);
      if (!Array.isArray(input.tasks) || !input.tasks.some((task) => task?.id === row.taskId)) errors.push(`${at}.taskId is not declared in tasks`);
      if (typeof row.completed !== "boolean") errors.push(`${at}.completed must be boolean`);
      if (!isRatePair(row.correctness)) errors.push(`${at}.correctness must be {correct,total} non-negative integers with correct <= total`);
      if (!isRatePair(row.citations)) errors.push(`${at}.citations must be {correct,total} non-negative integers with correct <= total`);
      if (!isNonNegativeInt(row.calls)) errors.push(`${at}.calls must be a non-negative integer`);
      if (row.measuredProviderTokens !== null && !isNonNegativeInt(row.measuredProviderTokens)) errors.push(`${at}.measuredProviderTokens must be an integer or null`);
      if (row.tokenEstimate !== null && !isNonNegativeInt(row.tokenEstimate)) errors.push(`${at}.tokenEstimate must be an integer or null`);
      if (row.measuredProviderTokens !== null && row.tokenEstimate !== null) errors.push(`${at} cannot mix measuredProviderTokens and tokenEstimate`);
      if (row.measuredProviderTokens === null && row.tokenEstimate === null && row.tokenEstimateMethod !== null) errors.push(`${at}.tokenEstimateMethod must be null when tokenEstimate is null`);
      if (row.tokenEstimate !== null && typeof row.tokenEstimateMethod !== "string") errors.push(`${at}.tokenEstimateMethod must name the estimate method`);
      if (!isNonNegativeInt(row.durationMs)) errors.push(`${at}.durationMs must be a non-negative integer`);
      if (!isNonNegativeInt(row.failures)) errors.push(`${at}.failures must be a non-negative integer`);
      if (!isNonNegativeInt(row.humanInterventions)) errors.push(`${at}.humanInterventions must be a non-negative integer`);
      if (!isObject(row.contextConsumption)) errors.push(`${at}.contextConsumption must be an object`);
      else {
        const c = row.contextConsumption;
        if (c.measuredTokens !== null && !isNonNegativeInt(c.measuredTokens)) errors.push(`${at}.contextConsumption.measuredTokens must be an integer or null`);
        if (c.estimatedTokens !== null && !isNonNegativeInt(c.estimatedTokens)) errors.push(`${at}.contextConsumption.estimatedTokens must be an integer or null`);
        if (c.measuredTokens !== null && c.estimatedTokens !== null) errors.push(`${at}.contextConsumption cannot mix measuredTokens and estimatedTokens`);
        if (c.estimatedTokens !== null && typeof c.estimateMethod !== "string") errors.push(`${at}.contextConsumption.estimateMethod must name the estimate method`);
        if (c.estimatedTokens === null && c.estimateMethod !== null) errors.push(`${at}.contextConsumption.estimateMethod must be null when estimatedTokens is null`);
        if (c.characters !== null && !isNonNegativeInt(c.characters)) errors.push(`${at}.contextConsumption.characters must be an integer or null`);
      }
      if (!("rawResult" in row)) errors.push(`${at}.rawResult is required (use null when no raw result was captured)`);
    }
    for (const [key, conditionsSeen] of pairs) {
      if (conditionsSeen.length !== 2 || CONDITIONS.some((condition) => !conditionsSeen.includes(condition))) errors.push(`unpaired record ${key}: every trial/task needs exactly one A and one B row`);
    }
  }
  return errors;
}

function sumKnown(rows, selector) {
  const values = rows.map(selector).filter((v) => Number.isFinite(v));
  return { total: values.length ? values.reduce((a, b) => a + b, 0) : null, available: values.length, rows: rows.length };
}

function rate(correct, total) { return total ? correct / total : null; }

function summarize(input) {
  const byCondition = {};
  for (const condition of CONDITIONS) {
    const rows = input.records.filter((row) => row.condition === condition);
    const correctnessCorrect = rows.reduce((n, row) => n + row.correctness.correct, 0);
    const correctnessTotal = rows.reduce((n, row) => n + row.correctness.total, 0);
    const citationCorrect = rows.reduce((n, row) => n + row.citations.correct, 0);
    const citationTotal = rows.reduce((n, row) => n + row.citations.total, 0);
    const measuredProvider = sumKnown(rows, (row) => row.measuredProviderTokens);
    const estimates = sumKnown(rows, (row) => row.tokenEstimate);
    const measuredContext = sumKnown(rows, (row) => row.contextConsumption.measuredTokens);
    const estimatedContext = sumKnown(rows, (row) => row.contextConsumption.estimatedTokens);
    byCondition[condition] = {
      taskRows: rows.length,
      completion: { completed: rows.filter((row) => row.completed).length, total: rows.length, rate: rate(rows.filter((row) => row.completed).length, rows.length) },
      correctness: { correct: correctnessCorrect, total: correctnessTotal, rate: rate(correctnessCorrect, correctnessTotal) },
      citationAccuracy: { accurate: citationCorrect, checked: citationTotal, rate: rate(citationCorrect, citationTotal) },
      calls: rows.length ? rows.reduce((n, row) => n + row.calls, 0) : null,
      measuredProviderTokens: measuredProvider,
      tokenEstimates: estimates,
      durationMs: rows.length ? rows.reduce((n, row) => n + row.durationMs, 0) : null,
      failures: rows.length ? rows.reduce((n, row) => n + row.failures, 0) : null,
      humanInterventions: rows.length ? rows.reduce((n, row) => n + row.humanInterventions, 0) : null,
      contextConsumption: {
        measuredTokens: measuredContext,
        estimatedTokens: estimatedContext,
        characters: sumKnown(rows, (row) => row.contextConsumption.characters),
      },
    };
  }
  return { schemaVersion: 1, benchmarkId: input.metadata.benchmarkId ?? null, sourceRecords: input.records.length, pairedTasks: input.records.length / 2, byCondition };
}

async function main(argv) {
  const [command, inputPath, ...rest] = argv;
  if (!command || !inputPath || !["validate", "summarize"].includes(command)) {
    console.error("Usage: node scripts/agent-browser-benchmark.mjs <validate|summarize> <input.json> [--out <summary.json>]");
    process.exitCode = 2;
    return;
  }
  const input = JSON.parse(await readFile(resolve(inputPath), "utf8"));
  const errors = validate(input);
  if (errors.length) {
    console.error(`Invalid benchmark records (${errors.length}):\n- ${errors.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  if (command === "validate") {
    console.log(JSON.stringify({ valid: true, records: input.records.length, pairedTasks: input.records.length / 2 }, null, 2));
    return;
  }
  const summary = summarize(input);
  const outIndex = rest.indexOf("--out");
  if (outIndex >= 0) {
    if (!rest[outIndex + 1]) throw new Error("--out requires a path");
    await writeFile(resolve(rest[outIndex + 1]), `${JSON.stringify(summary, null, 2)}\n`);
  }
  console.log(JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
