import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { EvidenceBatchResult } from "../shared/protocol.js";
import { normalizeWebUrl } from "../shared/url-policy.js";
import { atomicWritePrivate, readFileTextBounded } from "../utils/safe-file.js";

export const RESEARCH_MAX_PROJECTS = 100;
export const RESEARCH_MAX_SOURCES = 20;
export const RESEARCH_MAX_CLAIMS = 20;
export const RESEARCH_MAX_EVIDENCE = 20;
export const RESEARCH_MAX_RELATIONSHIPS = 50;
const MAX_STORE_BYTES = 8 * 1024 * 1024;
const MAX_QUOTES_PER_SOURCE = 3;

const levelSchema = z.enum(["high", "moderate", "low", "unknown"]);
const sourceTypeSchema = z.enum([
  "primary",
  "secondary",
  "reference",
  "dataset",
  "commentary",
  "other",
  "unknown",
]);
const relationshipTypeSchema = z.enum([
  "supports",
  "contradicts",
  "qualifies",
  "duplicates",
  "different_time_period",
  "different_definition",
  "different_population",
  "different_measurement",
  "unresolved",
]);

export const researchSourceInputSchema = z.object({
  url: z.string().min(1).max(4_000),
  title: z.string().max(300).optional(),
  author: z.string().max(200).optional(),
  publisher: z.string().max(200).optional(),
  publishedAt: z.string().max(80).optional(),
  sourceType: sourceTypeSchema,
  quality: levelSchema,
  qualityRationale: z.string().max(500).optional(),
  relevance: levelSchema,
  relevanceRationale: z.string().max(500).optional(),
});

export const researchEvidenceInputSchema = z.object({
  sourceUrl: z.string().min(1).max(4_000),
  quote: z.string().min(1).max(1_200),
  context: z.string().max(500).optional(),
});

export const researchClaimInputSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(1_200),
  kind: z.enum(["source_reported", "agent_inference", "unknown"]),
  evidence: z.array(researchEvidenceInputSchema).max(5),
});

export const researchRelationshipInputSchema = z.object({
  fromClaimId: z.string().min(1).max(64),
  toClaimId: z.string().min(1).max(64),
  type: relationshipTypeSchema,
  rationale: z.string().min(1).max(500),
});

export const researchSaveInputSchema = z.object({
  projectId: z.string().uuid().optional(),
  expectedRevision: z.number().int().min(1).max(1_000_000).optional(),
  name: z.string().min(1).max(64),
  question: z.string().min(1).max(1_000),
  scope: z.string().max(1_000).optional(),
  spaceId: z.string().max(200).optional(),
  spaceName: z.string().max(64).optional(),
  status: z.enum(["in_progress", "complete"]).default("in_progress"),
  sources: z.array(researchSourceInputSchema).max(RESEARCH_MAX_SOURCES),
  claims: z.array(researchClaimInputSchema).max(RESEARCH_MAX_CLAIMS),
  relationships: z
    .array(researchRelationshipInputSchema)
    .max(RESEARCH_MAX_RELATIONSHIPS),
});

export type ResearchSaveInput = z.infer<typeof researchSaveInputSchema>;

export interface PreparedCitation {
  claimId: string;
  sourceId: string;
  sourceUrl: string;
  quote: string;
  context?: string;
}

export interface PreparedResearchSave {
  input: ResearchSaveInput;
  sources: Array<z.infer<typeof researchSourceInputSchema> & {
    id: string;
    url: string;
    domain: string;
  }>;
  citations: PreparedCitation[];
}

export type ResearchEvidence = {
  sourceId: string;
  quote: string;
  context: string | null;
  verification: "quote_verified" | "unverified";
  matchMethod: "exact" | "normalized" | "context" | "fuzzy" | null;
  confidence: number | null;
  checkedAt: string;
  errorCode: string | null;
};

export type ResearchSource = {
  id: string;
  url: string;
  observedUrl: string | null;
  domain: string;
  title: string;
  titleProvenance: "browser_observed" | "agent_reported" | "unknown";
  author: string | null;
  publisher: string | null;
  publishedAt: string | null;
  metadataProvenance: "agent_reported";
  sourceType: z.infer<typeof sourceTypeSchema>;
  quality: z.infer<typeof levelSchema>;
  qualityRationale: string | null;
  relevance: z.infer<typeof levelSchema>;
  relevanceRationale: string | null;
  accessedAt: string;
};

export type ResearchClaim = {
  id: string;
  text: string;
  kind: "source_reported" | "agent_inference" | "unknown";
  evidenceStatus: "quote_verified" | "partially_verified" | "unverified";
  evidence: ResearchEvidence[];
};

export type ResearchRelationship = {
  fromClaimId: string;
  toClaimId: string;
  type: z.infer<typeof relationshipTypeSchema>;
  rationale: string;
  assessmentProvenance: "agent_assessed";
  evidenceState:
    | "both_claims_have_verified_quotes"
    | "one_claim_has_verified_quotes"
    | "neither_claim_has_verified_quotes";
};

export type ResearchProject = {
  id: string;
  revision: number;
  name: string;
  question: string;
  scope: string | null;
  spaceId: string | null;
  spaceName: string | null;
  status: "in_progress" | "complete";
  createdAt: string;
  updatedAt: string;
  sources: ResearchSource[];
  claims: ResearchClaim[];
  relationships: ResearchRelationship[];
};

export type ResearchProjectSummary = {
  id: string;
  revision: number;
  name: string;
  question: string;
  spaceName: string | null;
  status: "in_progress" | "complete";
  updatedAt: string;
  sourceCount: number;
  claimCount: number;
  relationshipCount: number;
};

export type ResearchVisibility = {
  project: ResearchProject;
  filteredSources: number;
  filteredClaims: number;
  filteredRelationships: number;
};

const evidenceSchema = z.object({
  sourceId: z.string(),
  quote: z.string(),
  context: z.string().nullable(),
  verification: z.enum(["quote_verified", "unverified"]),
  matchMethod: z.enum(["exact", "normalized", "context", "fuzzy"]).nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  checkedAt: z.string(),
  errorCode: z.string().nullable(),
});

const sourceSchema = z.object({
  id: z.string(),
  url: z.string(),
  observedUrl: z.string().nullable(),
  domain: z.string(),
  title: z.string(),
  titleProvenance: z.enum(["browser_observed", "agent_reported", "unknown"]),
  author: z.string().nullable(),
  publisher: z.string().nullable(),
  publishedAt: z.string().nullable(),
  metadataProvenance: z.literal("agent_reported"),
  sourceType: sourceTypeSchema,
  quality: levelSchema,
  qualityRationale: z.string().nullable(),
  relevance: levelSchema,
  relevanceRationale: z.string().nullable(),
  accessedAt: z.string(),
});

const claimSchema = z.object({
  id: z.string(),
  text: z.string(),
  kind: z.enum(["source_reported", "agent_inference", "unknown"]),
  evidenceStatus: z.enum(["quote_verified", "partially_verified", "unverified"]),
  evidence: z.array(evidenceSchema),
});

const relationshipSchema = z.object({
  fromClaimId: z.string(),
  toClaimId: z.string(),
  type: relationshipTypeSchema,
  rationale: z.string(),
  assessmentProvenance: z.literal("agent_assessed"),
  evidenceState: z.enum([
    "both_claims_have_verified_quotes",
    "one_claim_has_verified_quotes",
    "neither_claim_has_verified_quotes",
  ]),
});

const projectSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().min(1),
  name: z.string().min(1).max(64),
  question: z.string().min(1).max(1_000),
  scope: z.string().max(1_000).nullable(),
  spaceId: z.string().max(200).nullable(),
  spaceName: z.string().max(64).nullable(),
  status: z.enum(["in_progress", "complete"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  sources: z.array(sourceSchema).max(RESEARCH_MAX_SOURCES),
  claims: z.array(claimSchema).max(RESEARCH_MAX_CLAIMS),
  relationships: z.array(relationshipSchema).max(RESEARCH_MAX_RELATIONSHIPS),
});

const storeSchema = z.object({
  version: z.literal(1),
  projects: z.array(projectSchema).max(RESEARCH_MAX_PROJECTS),
});

function canonicalResearchUrl(raw: string): URL {
  const url = normalizeWebUrl(raw);
  if (!url || url.username || url.password) {
    throw new Error("Research sources must be credential-free http(s) URLs.");
  }
  url.hash = "";
  return url;
}

function sourceIdFor(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 20);
}

function claimEvidenceStatus(
  evidence: readonly ResearchEvidence[]
): ResearchClaim["evidenceStatus"] {
  if (evidence.length === 0) return "unverified";
  const verified = evidence.filter(
    (item) => item.verification === "quote_verified"
  ).length;
  if (verified === evidence.length) return "quote_verified";
  return verified > 0 ? "partially_verified" : "unverified";
}

export function prepareResearchSave(input: ResearchSaveInput): PreparedResearchSave {
  const parsed = researchSaveInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid research project: ${parsed.error.issues[0]?.message ?? "invalid input"}`);
  }
  const data = parsed.data;
  const sources = data.sources.map((source) => {
    const url = canonicalResearchUrl(source.url);
    return {
      ...source,
      url: url.href,
      id: sourceIdFor(url.href),
      domain: url.hostname.toLowerCase(),
    };
  });
  const byUrl = new Map<string, (typeof sources)[number]>();
  const byId = new Map(sources.map((source) => [source.id, source]));
  for (const source of sources) {
    if (byUrl.has(source.url)) {
      throw new Error(`Duplicate source URL: ${source.url}`);
    }
    byUrl.set(source.url, source);
    if (source.quality !== "unknown" && !source.qualityRationale?.trim()) {
      throw new Error(`Source ${source.domain} needs a rationale for its quality assessment.`);
    }
    if (source.relevance !== "unknown" && !source.relevanceRationale?.trim()) {
      throw new Error(`Source ${source.domain} needs a rationale for its relevance assessment.`);
    }
  }

  const claimIds = new Set<string>();
  const citations: PreparedCitation[] = [];
  const quoteCounts = new Map<string, number>();
  for (const claim of data.claims) {
    if (claimIds.has(claim.id)) throw new Error(`Duplicate claim id: ${claim.id}`);
    claimIds.add(claim.id);
    for (const evidence of claim.evidence) {
      const url = canonicalResearchUrl(evidence.sourceUrl).href;
      const source = byUrl.get(url);
      if (!source) {
        throw new Error(`Evidence for claim ${claim.id} must refer to a source in this project.`);
      }
      const count = (quoteCounts.get(url) ?? 0) + 1;
      if (count > MAX_QUOTES_PER_SOURCE) {
        throw new Error(`A save can verify at most ${MAX_QUOTES_PER_SOURCE} quotations per source.`);
      }
      quoteCounts.set(url, count);
      citations.push({
        claimId: claim.id,
        sourceId: source.id,
        sourceUrl: url,
        quote: evidence.quote,
        ...(evidence.context ? { context: evidence.context } : {}),
      });
    }
  }
  if (citations.length > RESEARCH_MAX_EVIDENCE) {
    throw new Error(`A save can verify at most ${RESEARCH_MAX_EVIDENCE} quotations.`);
  }
  for (const relation of data.relationships) {
    if (!claimIds.has(relation.fromClaimId) || !claimIds.has(relation.toClaimId)) {
      throw new Error("Every relationship must refer to claims in this project snapshot.");
    }
    if (relation.fromClaimId === relation.toClaimId) {
      throw new Error("A claim cannot have a relationship to itself.");
    }
  }
  // Keep this check close to source preparation so collisions cannot silently
  // merge two distinct source records.
  if (byId.size !== sources.length) throw new Error("Two source URLs produced the same source id.");
  return { input: data, sources, citations };
}

export class ResearchStore {
  readonly path: string;
  #warnedInvalid = false;

  constructor(dir: string, private readonly allowsUrl: (url: string) => boolean = () => true) {
    this.path = join(dir, "research.json");
  }

  list(limit = RESEARCH_MAX_PROJECTS): ResearchProjectSummary[] {
    return this.#read()
      .projects
      .map((project) => this.#visible(project))
      .sort((left, right) => right.project.updatedAt.localeCompare(left.project.updatedAt))
      .slice(0, limit)
      .map(({ project }) => summaryOf(project));
  }

  get(id: string): ResearchVisibility | null {
    const project = this.#read().projects.find((entry) => entry.id === id);
    return project ? this.#visible(project) : null;
  }

  /** Reject stale revisions and name collisions before browser verification runs. */
  assertCanSave(input: ResearchSaveInput): void {
    const file = this.#read();
    const existing = input.projectId
      ? file.projects.find((item) => item.id === input.projectId)
      : undefined;
    if (input.projectId && !existing) {
      throw new Error("The requested research project was not found.");
    }
    const named = file.projects.find(
      (item) => item.name.toLowerCase() === input.name.trim().toLowerCase()
    );
    if (named && named.id !== existing?.id) {
      throw new Error("A research project with this name already exists; read it and use its id to update it.");
    }
    if (existing && input.expectedRevision !== existing.revision) {
      throw new Error("Research project revision changed; read the latest project before updating it.");
    }
    if (!existing && input.expectedRevision !== undefined) {
      throw new Error("expectedRevision is only valid when updating an existing project.");
    }
    if (!existing && file.projects.length >= RESEARCH_MAX_PROJECTS) {
      throw new Error(`The research store holds at most ${RESEARCH_MAX_PROJECTS} projects.`);
    }
  }

  save(
    draft: PreparedResearchSave,
    batch: EvidenceBatchResult | null
  ): { project: ResearchProject; verification: Array<{
    claimId: string;
    sourceId: string;
    status: "quote_verified" | "unverified";
    matchMethod: ResearchEvidence["matchMethod"];
    confidence: number | null;
    errorCode: string | null;
  }> } {
    this.assertCanSave(draft.input);
    if (draft.citations.length > 0 && !batch) {
      throw new Error("Evidence verification results are required before saving.");
    }
    if (batch && batch.results.length !== draft.citations.length) {
      throw new Error("Evidence verification did not return one result per quotation; project was not saved.");
    }
    const now = new Date().toISOString();
    const sourceById = new Map(draft.sources.map((source) => [source.id, source]));
    const verification = draft.citations.map((citation, index) => {
      const result = batch?.results[index];
      const verified = result?.ok === true && result.verified === true;
      return {
        claimId: citation.claimId,
        sourceId: citation.sourceId,
        status: verified ? "quote_verified" as const : "unverified" as const,
        matchMethod: result?.matchMethod ?? null,
        confidence: result?.confidence ?? null,
        errorCode: result?.error?.code ?? null,
      };
    });
    let cursor = 0;
    const claims: ResearchClaim[] = draft.input.claims.map((claim) => {
      const evidence: ResearchEvidence[] = claim.evidence.map((inputEvidence) => {
        const citation = draft.citations[cursor];
        const result = batch?.results[cursor];
        const status = verification[cursor]?.status ?? "unverified";
        cursor += 1;
        if (!citation) throw new Error("Internal evidence ordering error.");
        const source = sourceById.get(citation.sourceId);
        if (!source) throw new Error("Internal source reference error.");
        return {
          sourceId: citation.sourceId,
          quote:
            status === "quote_verified" && result?.matchedQuote
              ? result.matchedQuote
              : inputEvidence.quote,
          context: inputEvidence.context ?? null,
          verification: status,
          matchMethod: result?.matchMethod ?? null,
          confidence: result?.confidence ?? null,
          checkedAt: now,
          errorCode: result?.error?.code ?? null,
        };
      });
      return {
        id: claim.id,
        text: claim.text,
        kind: claim.kind,
        evidenceStatus: claimEvidenceStatus(evidence),
        evidence,
      };
    });
    const claimById = new Map(claims.map((claim) => [claim.id, claim]));
    const relationships: ResearchRelationship[] = draft.input.relationships.map((item) => {
      const from = claimById.get(item.fromClaimId);
      const to = claimById.get(item.toClaimId);
      const fromVerified = from?.evidenceStatus === "quote_verified" || from?.evidenceStatus === "partially_verified";
      const toVerified = to?.evidenceStatus === "quote_verified" || to?.evidenceStatus === "partially_verified";
      return {
        fromClaimId: item.fromClaimId,
        toClaimId: item.toClaimId,
        type: item.type,
        rationale: item.rationale,
        assessmentProvenance: "agent_assessed",
        evidenceState: fromVerified && toVerified
          ? "both_claims_have_verified_quotes"
          : fromVerified || toVerified
            ? "one_claim_has_verified_quotes"
            : "neither_claim_has_verified_quotes",
      };
    });
    const file = this.#read();
    const existing = draft.input.projectId
      ? file.projects.find((item) => item.id === draft.input.projectId)
      : undefined;
    if (draft.input.projectId && !existing) {
      throw new Error("The requested research project was not found.");
    }
    const named = file.projects.find(
      (item) => item.name.toLowerCase() === draft.input.name.trim().toLowerCase()
    );
    if (named && named.id !== existing?.id) {
      throw new Error("A research project with this name already exists; read it and use its id to update it.");
    }
    if (existing && draft.input.expectedRevision !== existing.revision) {
      throw new Error("Research project revision changed; read the latest project before updating it.");
    }
    if (!existing && draft.input.expectedRevision !== undefined) {
      throw new Error("expectedRevision is only valid when updating an existing project.");
    }
    if (!existing && file.projects.length >= RESEARCH_MAX_PROJECTS) {
      throw new Error(`The research store holds at most ${RESEARCH_MAX_PROJECTS} projects.`);
    }
    const project: ResearchProject = {
      id: existing?.id ?? randomUUID(),
      revision: (existing?.revision ?? 0) + 1,
      name: draft.input.name.trim(),
      question: draft.input.question.trim(),
      scope: draft.input.scope?.trim() || null,
      spaceId: draft.input.spaceId?.trim() || null,
      spaceName: draft.input.spaceName?.trim() || null,
      status: draft.input.status,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      sources: draft.sources.map((source) => {
        const evidenceResultIndex = draft.citations.findIndex((citation) => citation.sourceId === source.id);
        const result = evidenceResultIndex >= 0 ? batch?.results[evidenceResultIndex] : undefined;
        const observed = result?.url ? normalizeWebUrl(result.url) : null;
        let observedUrl: string | null = null;
        if (observed && !observed.username && !observed.password) {
          observed.hash = "";
          observedUrl = observed.href;
        }
        const title = result?.title?.trim() || source.title?.trim() || "";
        return {
          id: source.id,
          url: source.url,
          observedUrl,
          domain: source.domain,
          title,
          titleProvenance: result?.title?.trim()
            ? "browser_observed" as const
            : source.title?.trim()
              ? "agent_reported" as const
              : "unknown" as const,
          author: source.author?.trim() || null,
          publisher: source.publisher?.trim() || null,
          publishedAt: source.publishedAt?.trim() || null,
          metadataProvenance: "agent_reported" as const,
          sourceType: source.sourceType,
          quality: source.quality,
          qualityRationale: source.qualityRationale?.trim() || null,
          relevance: source.relevance,
          relevanceRationale: source.relevanceRationale?.trim() || null,
          accessedAt: now,
        };
      }),
      claims,
      relationships,
    };
    const projects = existing
      ? file.projects.map((item) => item.id === existing.id ? project : item)
      : [...file.projects, project];
    this.#write(projects);
    return { project, verification };
  }

  delete(id: string, expectedRevision: number): boolean {
    const file = this.#read();
    const index = file.projects.findIndex((project) => project.id === id);
    if (index < 0) return false;
    if (file.projects[index]?.revision !== expectedRevision) {
      throw new Error("Research project revision changed; read the latest project before deleting it.");
    }
    file.projects.splice(index, 1);
    this.#write(file.projects);
    return true;
  }

  #visible(project: ResearchProject): ResearchVisibility {
    const sources = project.sources.filter((source) =>
      this.allowsUrl(source.url) &&
      (!source.observedUrl || this.allowsUrl(source.observedUrl))
    );
    const allowedIds = new Set(sources.map((source) => source.id));
    const claims = project.claims.flatMap((claim) => {
      const evidence = claim.evidence.filter((item) => allowedIds.has(item.sourceId));
      if (claim.evidence.length > 0 && evidence.length === 0) return [];
      return [{ ...claim, evidence, evidenceStatus: claimEvidenceStatus(evidence) }];
    });
    const claimIds = new Set(claims.map((claim) => claim.id));
    const relationships = project.relationships.filter(
      (item) => claimIds.has(item.fromClaimId) && claimIds.has(item.toClaimId)
    );
    return {
      project: { ...project, sources, claims, relationships },
      filteredSources: project.sources.length - sources.length,
      filteredClaims: project.claims.length - claims.length,
      filteredRelationships: project.relationships.length - relationships.length,
    };
  }

  #read(): { projects: ResearchProject[] } {
    if (!existsSync(this.path)) return { projects: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileTextBounded(this.path, MAX_STORE_BYTES));
    } catch (error) {
      throw new Error(`Could not read the research store: ${(error as Error).message}`);
    }
    const result = storeSchema.safeParse(parsed);
    if (!result.success) throw new Error("Could not read the research store: invalid file structure.");
    const projects = result.data.projects.filter((project) => {
      const sourceIds = new Set(project.sources.map((source) => source.id));
      const claimIds = new Set(project.claims.map((claim) => claim.id));
      return (
        project.sources.every((source) => {
          try {
            const normalized = canonicalResearchUrl(source.url);
            return source.id === sourceIdFor(normalized.href) && source.domain === normalized.hostname.toLowerCase();
          } catch {
            return false;
          }
        }) &&
        project.claims.every((claim) => claim.evidence.every((item) => sourceIds.has(item.sourceId))) &&
        project.relationships.every((item) => claimIds.has(item.fromClaimId) && claimIds.has(item.toClaimId))
      );
    });
    if (projects.length !== result.data.projects.length && !this.#warnedInvalid) {
      this.#warnedInvalid = true;
      console.error(`zen-mcp: ignored ${result.data.projects.length - projects.length} invalid research record(s).`);
    }
    return { projects };
  }

  #write(projects: ResearchProject[]): void {
    const parsed = storeSchema.parse({ version: 1, projects });
    const text = `${JSON.stringify(parsed, null, 2)}\n`;
    if (Buffer.byteLength(text, "utf8") > MAX_STORE_BYTES) {
      throw new Error(`The research store would exceed ${MAX_STORE_BYTES} bytes.`);
    }
    atomicWritePrivate(this.path, text);
  }
}

export function summaryOf(project: ResearchProject): ResearchProjectSummary {
  return {
    id: project.id,
    revision: project.revision,
    name: project.name,
    question: project.question,
    spaceName: project.spaceName,
    status: project.status,
    updatedAt: project.updatedAt,
    sourceCount: project.sources.length,
    claimCount: project.claims.length,
    relationshipCount: project.relationships.length,
  };
}
