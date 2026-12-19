import SwaggerParser from '@apidevtools/swagger-parser';
import { componentSchemaNames, toStorableSchema } from './schema-utils';

/** n component schemas that all reference each other (Customer <-> Invoice <-> Subscription ...). */
function interlinkedSpec(n: number) {
  const schemas: Record<string, any> = {};
  for (let i = 0; i < n; i++) {
    const properties: Record<string, any> = { id: { type: 'string' } };
    for (let j = 0; j < n; j++) if (j !== i) properties[`s${j}`] = { $ref: `#/components/schemas/S${j}` };
    schemas[`S${i}`] = { type: 'object', properties };
  }
  return {
    openapi: '3.0.3',
    info: { title: 't', version: '1' },
    paths: { '/x': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/S0' } } } }, responses: { '200': { description: 'ok' } } } } },
    components: { schemas },
  };
}

describe('toStorableSchema', () => {
  it('stays small and fast for mutually recursive component schemas', async () => {
    const api: any = await SwaggerParser.dereference(interlinkedSpec(8) as any);
    const started = Date.now();
    const out = toStorableSchema(api.paths['/x'].post.requestBody.content['application/json'].schema, componentSchemaNames(api));
    const json = JSON.stringify(out);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(json.length).toBeLessThan(200_000);
    expect(json).toContain('not expanded further');
  });

  it('still expands a component reused by sibling fields', async () => {
    const api: any = await SwaggerParser.dereference({
      openapi: '3.0.3', info: { title: 't', version: '1' },
      paths: { '/o': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } }, responses: { '200': { description: 'ok' } } } } },
      components: { schemas: {
        Address: { type: 'object', properties: { city: { type: 'string' } } },
        Order: { type: 'object', properties: { billing: { $ref: '#/components/schemas/Address' }, shipping: { $ref: '#/components/schemas/Address' } } },
      } },
    } as any);
    const out: any = toStorableSchema(api.paths['/o'].post.requestBody.content['application/json'].schema, componentSchemaNames(api));
    expect(out.properties.billing.properties.city).toEqual({ type: 'string' });
    expect(out.properties.shipping.properties.city).toEqual({ type: 'string' });
  });
});
