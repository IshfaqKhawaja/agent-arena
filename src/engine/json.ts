/** Pull the JSON object an agent was asked to end its message with. Agents wrap it in prose, fences, or both. */

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** End index (exclusive) of the balanced `{...}` starting at `start`, or -1. */
function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** The last JSON object in the text: fenced blocks first, then any balanced top-level object. */
export function extractJson(text: string): Record<string, unknown> | undefined {
  const fences = [...text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (let i = fences.length - 1; i >= 0; i--) {
    const v = parseObject(fences[i].trim());
    if (v) return v;
  }
  let found: Record<string, unknown> | undefined;
  let i = text.indexOf('{');
  while (i >= 0) {
    const end = balancedEnd(text, i);
    if (end < 0) {
      i = text.indexOf('{', i + 1);
      continue;
    }
    const v = parseObject(text.slice(i, end));
    if (v) {
      found = v;
      i = text.indexOf('{', end);
    } else {
      i = text.indexOf('{', i + 1);
    }
  }
  return found;
}

/** A reply without the JSON block it ends with. */
export function withoutJson(text: string): string {
  const fence = text.lastIndexOf('```json');
  if (fence >= 0) return text.slice(0, fence).trimEnd();
  const brace = text.lastIndexOf('\n{');
  return brace >= 0 && text.trimEnd().endsWith('}') ? text.slice(0, brace).trimEnd() : text.trimEnd();
}

export function asStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim()).map((x) => (x as string).trim());
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return [];
}

export function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', 'yes', 'approve', 'approved'].includes(s)) return true;
    if (['false', 'no', 'reject', 'rejected'].includes(s)) return false;
  }
  return undefined;
}
