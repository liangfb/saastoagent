/** Named component schemas nested deeper than this on one path become placeholders. */
export const MAX_NAMED_DEPTH = 3;
/** Hard cap on emitted schema nodes per stored schema (fallback for very wide specs). */
export const MAX_SCHEMA_NODES = 5000;

/**
 * Make a dereferenced OpenAPI schema storable as JSON and bounded in size.
 *
 * Full dereferencing turns recursive schemas (Category.parent -> Category) into
 * object cycles, and interlinked components (Customer <-> Invoice <-> Charge…)
 * into graphs whose naive expansion grows combinatorially. So:
 * - a cycle is cut where it closes ("Recursive reference to X (not expanded)");
 * - named components are expanded at most MAX_NAMED_DEPTH levels deep per path;
 * - at most MAX_SCHEMA_NODES nodes are emitted per schema.
 * Cut points become small `{ type: 'object', description }` placeholders, so
 * tool schemas never carry dangling $refs.
 *
 * `names` maps component schema objects (identity) to their component name.
 */
export function toStorableSchema(schema: unknown, names: Map<object, string>): unknown {
  let nodes = 0;
  const walk = (node: unknown, ancestors: Set<object>, namedDepth: number): unknown => {
    if (Array.isArray(node)) return node.map((item) => walk(item, ancestors, namedDepth));
    if (!node || typeof node !== 'object') return node;
    const name = names.get(node);
    if (ancestors.has(node)) {
      return {
        type: 'object',
        description: `Recursive reference to ${name ?? 'parent schema'} (not expanded)`,
      };
    }
    if (name && (namedDepth >= MAX_NAMED_DEPTH || nodes >= MAX_SCHEMA_NODES)) {
      return { type: 'object', description: `${name} (not expanded further)` };
    }
    nodes++;
    ancestors.add(node);
    const depth = name ? namedDepth + 1 : namedDepth;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value, ancestors, depth);
    ancestors.delete(node);
    return out;
  };
  return walk(schema, new Set<object>(), 0);
}

/** Identity map of components.schemas objects -> component name. */
export function componentSchemaNames(api: any): Map<object, string> {
  const names = new Map<object, string>();
  for (const [name, schema] of Object.entries<any>(api?.components?.schemas ?? api?.definitions ?? {})) {
    if (schema && typeof schema === 'object') names.set(schema, name);
  }
  return names;
}
