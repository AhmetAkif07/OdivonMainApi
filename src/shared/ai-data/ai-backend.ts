/**
 * OdivonAI data (Faz 3.2) lives in MongoDB Atlas, database `odivon_ai`: `aiLeads`, `aiResearchRuns`
 * and the runner status document in `platformSettings`. These are the few operations the API needs,
 * shaped so that they can cross the Durable Object boundary as JSON (src/live/ai-data-gateway.ts).
 */
export type Doc = Record<string, any>;

export interface AiFindQuery {
  filter: Doc;
  sort?: Record<string, 1 | -1>;
  limit?: number;
  projection?: Record<string, 1>;
}

export type AiWriteOp =
  /** Firestore `set` without merge: the whole document (upsert). */
  | { kind: 'replace'; id: string; doc: Doc }
  /** Firestore `set(..., { merge: true })`: top-level fields (upsert). */
  | { kind: 'merge'; id: string; set: Doc }
  /** Firestore `update`: only an existing document; `expect` adds conditions (compare-and-swap). */
  | { kind: 'update'; id: string; set?: Doc; inc?: Record<string, number>; addToSet?: Record<string, unknown[]>; expect?: Doc };

export interface AiBackend {
  /** Documents with their `_id`. */
  find(collection: string, query: AiFindQuery): Promise<Doc[]>;
  /** Applies the ops in order; returns how many documents the ops matched in total. */
  write(collection: string, ops: AiWriteOp[]): Promise<{ matched: number }>;
}

export const AI_COLLECTIONS = ['aiLeads', 'aiResearchRuns', 'platformSettings'] as const;
export type AiCollectionName = (typeof AI_COLLECTIONS)[number];

/** Research runs are removed by a TTL index 60 days after they were created (leads stay). */
export const AI_RUN_TTL_MS = 60 * 24 * 60 * 60 * 1000;
