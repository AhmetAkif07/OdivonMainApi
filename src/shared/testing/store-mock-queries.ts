/**
 * Tests only: `listBy` / `listFrom` / `listBetweenAny` / `listNewest` for a jest store mock whose
 * `list(name)` returns the collection's rows, so specs written for whole-collection reads keep
 * their fixtures when the service reads less.
 */
type Row = Record<string, unknown>;
type ListFn = (name: string) => unknown;

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function queriesFromList(list: ListFn) {
  const rows = async (name: string) => ((await list(name)) as Row[] | undefined) ?? [];
  return {
    listBy: async (name: string, field: string, value: unknown) => (await rows(name)).filter((row) => row[field] === value),
    listFrom: async (name: string, field: string, from: string) => (await rows(name)).filter((row) => text(row[field]) >= from),
    listBetweenAny: async (name: string, fields: string[], fromDay: string, toDay: string) =>
      (await rows(name)).filter((row) => fields.some((field) => text(row[field]) >= fromDay && text(row[field]) < toDay)),
    listNewest: async (name: string, field: string, limit: number, before?: string) =>
      (await rows(name))
        .filter((row) => before === undefined || text(row[field]) < before)
        .sort((left, right) => text(right[field]).localeCompare(text(left[field])))
        .slice(0, limit),
  };
}
