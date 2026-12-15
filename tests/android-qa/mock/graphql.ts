/**
 * Just enough GraphQL for the MATO mock: one query operation with variables, aliases, arguments,
 * nested selections, inline fragments and `__typename`. Named fragments, directives and mutations are
 * rejected so an unsupported client query fails loudly instead of receiving a guessed shape.
 */
export type GraphValue = null | boolean | number | string | GraphValue[] | { [key: string]: GraphValue };
export interface Field { alias?: string; name: string; args: Record<string, GraphValue>; selections: Selection[] }
type Selection = Field | { on?: string; selections: Selection[] };
type Raw = { kind: 'var'; name: string } | { kind: 'enum'; value: string } | { kind: 'list'; items: Raw[] } | { kind: 'object'; fields: Record<string, Raw> } | { kind: 'scalar'; value: GraphValue };

export class GraphQLError extends Error {}

function tokenize(source: string): string[] {
  const tokens: string[] = [];
  const pattern = /\s+|,|#[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|\.\.\.|[{}()[\]:$!=@]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[_A-Za-z][_0-9A-Za-z]*|./gy;
  for (let match = pattern.exec(source); match && match[0]; match = pattern.exec(source)) {
    const token = match[0];
    if (/^(?:\s+|,|#.*)$/.test(token)) continue;
    if (token.length === 1 && !/[{}()[\]:$!=@\w-]/.test(token)) throw new GraphQLError(`Unexpected character "${token}"`);
    tokens.push(token);
  }
  return tokens;
}

/** The root selections of the query and the operation's variables applied to their arguments. */
export function parseQuery(source: string, variables: Record<string, unknown> = {}): Field[] {
  const tokens = tokenize(source); let index = 0;
  const peek = () => tokens[index];
  const next = () => { const token = tokens[index++]; if (token === undefined) throw new GraphQLError('Unexpected end of query'); return token; };
  const expect = (token: string) => { const actual = next(); if (actual !== token) throw new GraphQLError(`Expected "${token}", found "${actual}"`); };
  const name = () => { const token = next(); if (!/^[_A-Za-z]/.test(token)) throw new GraphQLError(`Expected a name, found "${token}"`); return token; };

  function value(): Raw {
    const token = next();
    if (token === '$') return { kind: 'var', name: name() };
    if (token === '[') { const items: Raw[] = []; while (peek() !== ']') items.push(value()); next(); return { kind: 'list', items }; }
    if (token === '{') {
      const fields: Record<string, Raw> = {};
      while (peek() !== '}') { const key = name(); expect(':'); fields[key] = value(); }
      next(); return { kind: 'object', fields };
    }
    if (token.startsWith('"""')) return { kind: 'scalar', value: token.slice(3, -3) };
    if (token.startsWith('"')) return { kind: 'scalar', value: JSON.parse(token) as string };
    if (/^-?\d/.test(token)) return { kind: 'scalar', value: Number(token) };
    if (token === 'true' || token === 'false') return { kind: 'scalar', value: token === 'true' };
    if (token === 'null') return { kind: 'scalar', value: null };
    if (/^[_A-Za-z]/.test(token)) return { kind: 'enum', value: token };
    throw new GraphQLError(`Unexpected "${token}" in arguments`);
  }
  function resolve(raw: Raw): GraphValue {
    switch (raw.kind) {
      case 'var': return (variables[raw.name] ?? null) as GraphValue;
      case 'enum': return raw.value;
      case 'list': return raw.items.map(resolve);
      case 'object': return Object.fromEntries(Object.entries(raw.fields).map(([key, item]) => [key, resolve(item)]));
      default: return raw.value;
    }
  }
  function selectionSet(): Selection[] {
    expect('{'); const selections: Selection[] = [];
    while (peek() !== '}') {
      if (peek() === '...') {
        next();
        if (peek() !== 'on' && peek() !== '{') throw new GraphQLError('Named fragments are not supported by the mock');
        let on: string | undefined;
        if (peek() === 'on') { next(); on = name(); }
        selections.push({ on, selections: selectionSet() });
        continue;
      }
      if (peek() === '@') throw new GraphQLError('Directives are not supported by the mock');
      let fieldName = name(); let alias: string | undefined;
      if (peek() === ':') { next(); alias = fieldName; fieldName = name(); }
      const args: Record<string, GraphValue> = {};
      if (peek() === '(') { next(); while (peek() !== ')') { const key = name(); expect(':'); args[key] = resolve(value()); } next(); }
      selections.push({ alias, name: fieldName, args, selections: peek() === '{' ? selectionSet() : [] });
    }
    next(); return selections;
  }

  if (peek() === 'query') {
    next();
    if (peek() && /^[_A-Za-z]/.test(peek()!)) name();
    // Variable definitions only declare types; values come from `variables`.
    if (peek() === '(') { let depth = 0; do { const token = next(); if (token === '(') depth++; if (token === ')') depth--; } while (depth > 0); }
  } else if (peek() !== '{') throw new GraphQLError('Only query operations are supported by the mock');
  const root = selectionSet();
  if (index !== tokens.length) throw new GraphQLError('Only one operation per request is supported by the mock');
  return root.flatMap(selection => 'name' in selection ? [selection] : selection.selections.filter((item): item is Field => 'name' in item));
}

/** A resolver value: data, or a function of the field's arguments returning data. */
export type Resolved = unknown;

/** Shape `value` exactly as `selections` ask, calling function-valued fields with their arguments. */
export function project(value: Resolved, selections: readonly Selection[], unknown: Set<string>, path = ''): unknown {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(item => project(item, selections, unknown, path));
  if (!selections.length) return value;
  if (typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  const apply = (items: readonly Selection[]) => {
    for (const selection of items) {
      if (!('name' in selection)) {
        if (!selection.on || selection.on === record.__typename) apply(selection.selections);
        continue;
      }
      const key = selection.alias ?? selection.name;
      if (!(selection.name in record)) { unknown.add(`${path}${selection.name}`); output[key] = null; continue; }
      const raw = record[selection.name];
      const resolved = typeof raw === 'function' ? (raw as (args: Record<string, GraphValue>) => unknown)(selection.args) : raw;
      output[key] = project(resolved, selection.selections, unknown, `${path}${selection.name}.`);
    }
  };
  apply(selections);
  return output;
}
