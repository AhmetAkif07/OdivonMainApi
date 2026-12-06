import { AiBackend, AiFindQuery, AiWriteOp, Doc } from '../ai-data/ai-backend';
import { toWriteModel } from '../ai-data/mongo-backend';

/**
 * MongoDB semantics in memory, for tests: the AI store's queries and writes (equality, `$in`, array
 * membership, ranges, sort, limit, projection, `$set` with dot paths, `$inc`, `$addToSet`, upserts,
 * compare-and-swap filters). Documents live in a map keyed `collection/id`, which may be a
 * FakeFirestore's `docs`, so a test can seed and assert the same way in both modes.
 */
export class FakeMongoBackend implements AiBackend {
  finds = 0;
  writes = 0;

  constructor(private readonly docs: () => Map<string, Record<string, unknown>>) {}

  private rows(collection: string): Array<[string, Doc]> {
    return [...this.docs().entries()]
      .filter(([path]) => path.startsWith(`${collection}/`) && !path.slice(collection.length + 1).includes('/'))
      .map(([path, doc]) => [path.slice(collection.length + 1), doc as Doc]);
  }

  async find(collection: string, query: AiFindQuery): Promise<Doc[]> {
    this.finds++;
    let rows = this.rows(collection).filter(([id, doc]) => matches(id, doc, query.filter));
    if (query.sort) {
      const fields = Object.entries(query.sort);
      rows = rows.sort(([, a], [, b]) => {
        for (const [field, direction] of fields) {
          const order = compare(getPath(a, field), getPath(b, field));
          if (order) return order * direction;
        }
        return 0;
      });
    }
    if (query.limit) rows = rows.slice(0, query.limit);
    return rows.map(([id, doc]) => ({ ...structuredClone(query.projection ? project(doc, query.projection) : doc), _id: id }));
  }

  async write(collection: string, ops: AiWriteOp[]): Promise<{ matched: number }> {
    this.writes++;
    let matched = 0;
    for (const op of ops) {
      const model = toWriteModel(collection, op);
      const path = `${collection}/${op.id}`;
      const current = this.docs().get(path) as Doc | undefined;
      if ('replaceOne' in model) {
        this.docs().set(path, structuredClone(model.replaceOne.replacement));
        matched++;
        continue;
      }
      const { filter, update, upsert } = model.updateOne;
      if (!current ? !upsert : !matches(op.id, current, filter)) continue;
      const next = structuredClone(current ?? {});
      for (const [field, value] of Object.entries((update.$set ?? {}) as Doc)) setPath(next, field, structuredClone(value));
      for (const [field, by] of Object.entries((update.$inc ?? {}) as Record<string, number>)) {
        setPath(next, field, (Number(getPath(next, field)) || 0) + by);
      }
      for (const [field, spec] of Object.entries((update.$addToSet ?? {}) as Record<string, { $each: unknown[] }>)) {
        const list = Array.isArray(getPath(next, field)) ? [...(getPath(next, field) as unknown[])] : [];
        for (const value of spec.$each) if (!list.some((item) => JSON.stringify(item) === JSON.stringify(value))) list.push(value);
        setPath(next, field, list);
      }
      this.docs().set(path, next);
      matched++;
    }
    return { matched };
  }
}

function matches(id: string, doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    const value = field === '_id' ? id : getPath(doc, field);
    if (condition && typeof condition === 'object' && !Array.isArray(condition) && Object.keys(condition).some((key) => key.startsWith('$'))) {
      return Object.entries(condition as Doc).every(([op, operand]) => {
        if (op === '$in') return (operand as unknown[]).some((item) => equals(value, item));
        if (op === '$ne') return !equals(value, operand);
        if (value === undefined || value === null) return false;
        const order = compare(value, operand);
        return op === '$gte' ? order >= 0 : op === '$gt' ? order > 0 : op === '$lte' ? order <= 0 : op === '$lt' ? order < 0 : false;
      });
    }
    return equals(value, condition);
  });
}

/** Mongo equality: null matches a missing field, an array field matches any of its items. */
function equals(value: unknown, wanted: unknown): boolean {
  if (wanted === null) return value === null || value === undefined;
  if (Array.isArray(value) && !Array.isArray(wanted)) return value.some((item) => JSON.stringify(item) === JSON.stringify(wanted));
  return JSON.stringify(value) === JSON.stringify(wanted);
}

/** Missing values sort first, like Mongo's null. */
function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function getPath(doc: Doc, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Doc)[key] : undefined), doc);
}

function setPath(doc: Doc, path: string, value: unknown): void {
  const keys = path.split('.');
  let target = doc;
  for (const key of keys.slice(0, -1)) {
    if (!target[key] || typeof target[key] !== 'object') target[key] = {};
    target = target[key] as Doc;
  }
  target[keys[keys.length - 1]] = value;
}

function project(doc: Doc, projection: Record<string, 1>): Doc {
  const out: Doc = {};
  for (const field of Object.keys(projection)) {
    const value = getPath(doc, field);
    if (value !== undefined) setPath(out, field, value);
  }
  return out;
}
