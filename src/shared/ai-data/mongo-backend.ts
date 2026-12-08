import type { Db } from 'mongodb';
import { AI_COLLECTIONS, AI_RUN_TTL_MS, AiBackend, AiFindQuery, AiWriteOp, Doc } from './ai-backend';

/**
 * The MongoDB driver itself. In a Node server it is used directly; on Cloudflare it runs only inside
 * the AiDataGateway Durable Object, which keeps one connection open between requests (a plain
 * Worker cannot reuse sockets across requests). The driver is imported on first use, so neither
 * the isolate nor Nest pays for loading it at startup.
 */
export class DirectMongoBackend implements AiBackend {
  private db: Promise<Db> | null = null;

  constructor(
    private readonly uri: string,
    private readonly dbName = 'odivon_ai',
  ) {}

  private database(): Promise<Db> {
    this.db ??= (async () => {
      const { MongoClient } = await import('mongodb');
      const client = new MongoClient(this.uri, {
        maxPoolSize: 3,
        maxIdleTimeMS: 30_000,
        appName: 'odivon-main-api',
        serverSelectionTimeoutMS: 4_000,
        connectTimeoutMS: 4_000,
      });
      await client.connect();
      return client.db(this.dbName);
    })().catch((error: unknown) => {
      this.db = null;
      throw error;
    });
    return this.db;
  }

  async find(collection: string, query: AiFindQuery): Promise<Doc[]> {
    assertCollection(collection);
    const db = await this.database();
    return db
      .collection<Doc>(collection)
      .find(query.filter, { sort: query.sort, limit: query.limit, projection: query.projection })
      .toArray();
  }

  async write(collection: string, ops: AiWriteOp[]): Promise<{ matched: number }> {
    assertCollection(collection);
    if (!ops.length) return { matched: 0 };
    const db = await this.database();
    const target = db.collection<Doc>(collection);
    const models = ops.map((op) => toWriteModel(collection, op));
    if (models.length === 1) {
      const model = models[0];
      if ('replaceOne' in model) {
        const result = await target.replaceOne(model.replaceOne.filter, model.replaceOne.replacement, { upsert: true });
        return { matched: result.matchedCount + result.upsertedCount };
      }
      const result = await target.updateOne(model.updateOne.filter, model.updateOne.update, { upsert: model.updateOne.upsert });
      return { matched: result.matchedCount + result.upsertedCount };
    }
    const result = await target.bulkWrite(models as never, { ordered: true });
    return { matched: result.matchedCount + result.upsertedCount };
  }
}

type WriteModel =
  | { replaceOne: { filter: Doc; replacement: Doc } }
  | { updateOne: { filter: Doc; update: Doc; upsert: boolean } };

export function toWriteModel(collection: string, op: AiWriteOp): WriteModel {
  if (op.kind === 'replace') {
    const { _id: _ignored, ...doc } = op.doc;
    return { replaceOne: { filter: { _id: op.id }, replacement: withExpiry(collection, doc) } };
  }
  if (op.kind === 'merge') {
    return { updateOne: { filter: { _id: op.id }, update: { $set: withExpiry(collection, op.set) }, upsert: true } };
  }
  const update: Doc = {};
  if (op.set && Object.keys(op.set).length) update.$set = op.set;
  if (op.inc && Object.keys(op.inc).length) update.$inc = op.inc;
  if (op.addToSet && Object.keys(op.addToSet).length) {
    update.$addToSet = Object.fromEntries(Object.entries(op.addToSet).map(([field, values]) => [field, { $each: values }]));
  }
  if (!Object.keys(update).length) update.$set = {};
  return { updateOne: { filter: { ...(op.expect ?? {}), _id: op.id }, update, upsert: false } };
}

/** New research runs get the TTL field (a Date, which the TTL index needs; JSON round-trips turn it into ISO text). */
function withExpiry(collection: string, doc: Doc): Doc {
  if (collection !== 'aiResearchRuns') return doc;
  if (doc.expiresAt instanceof Date) return doc;
  if (typeof doc.expiresAt === 'string') {
    const parsed = Date.parse(doc.expiresAt);
    if (!Number.isNaN(parsed)) return { ...doc, expiresAt: new Date(parsed) };
  }
  if (typeof doc.createdAt !== 'string') return doc;
  const created = Date.parse(doc.createdAt);
  return Number.isNaN(created) ? doc : { ...doc, expiresAt: new Date(created + AI_RUN_TTL_MS) };
}

function assertCollection(collection: string): void {
  if (!(AI_COLLECTIONS as readonly string[]).includes(collection)) throw new Error(`Unknown AI collection: ${collection}`);
}
