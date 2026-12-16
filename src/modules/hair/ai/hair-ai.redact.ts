/** Keys never sent to the model (KVKK): contact details, identity numbers, free-text notes. */
const DROP_KEYS = /phone|email|e-?posta|tc(kimlik)?no|identity|address|adres|notes?$|birth|iban|token|password|secret|photo|url$/i;
/** Person-name keys shortened to "Ayşe Y." before they reach the model. */
const NAME_KEYS = new Set(['customerName', 'customerFullName']);

const MAX_DEPTH = 8;

/** "Ayşe Yılmaz" → "Ayşe Y."; one word stays as is. */
export function shortName(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1]!.charAt(0).toLocaleUpperCase('tr-TR')}.`;
}

/**
 * A copy of report / list data that is safe to hand to the model: contact fields removed,
 * customer names shortened, document bookkeeping (createdBy, deletedAt…) dropped.
 */
export function redactForAi(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (Array.isArray(value)) return value.map((item) => redactForAi(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (DROP_KEYS.test(key)) continue;
    if (key === 'createdBy' || key === 'updatedBy' || key === 'deletedAt' || key === 'tenantId') continue;
    if (key === 'firstName' || key === 'lastName') {
      out[key] = key === 'lastName' && typeof item === 'string' ? `${item.charAt(0)}.` : item;
      continue;
    }
    out[key] = NAME_KEYS.has(key) && typeof item === 'string' ? shortName(item) : redactForAi(item, depth + 1);
  }
  return out;
}
