/**
 * Make a dereferenced OpenAPI schema storable as JSON. Full dereferencing turns
 * recursive schemas (e.g. Category.parent -> Category) into object cycles; each
 * cycle is cut where it closes and replaced by a small placeholder, so the
 * outer shape survives and tool schemas never carry dangling $refs.
 *
 * `names` maps component schema objects (identity) to their component name.
 */
export function toStorableSchema(schema: unknown, names: Map<object, string>): unknown {
  const walk = (node: unknown, ancestors: Set<object>): unknown => {
    if (Array.isArray(node)) return node.map((item) => walk(item, ancestors));
    if (!node || typeof node !== 'object') return node;
    if (ancestors.has(node)) {
      const name = names.get(node);
      return {
        type: 'object',
        description: `Recursive reference to ${name ?? 'parent schema'} (not expanded)`,
      };
    }
    ancestors.add(node);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value, ancestors);
    ancestors.delete(node);
    return out;
  };
  return walk(schema, new Set<object>());
}

/** Identity map of components.schemas objects -> component name. */
export function componentSchemaNames(api: any): Map<object, string> {
  const names = new Map<object, string>();
  for (const [name, schema] of Object.entries<any>(api?.components?.schemas ?? api?.definitions ?? {})) {
    if (schema && typeof schema === 'object') names.set(schema, name);
  }
  return names;
}
