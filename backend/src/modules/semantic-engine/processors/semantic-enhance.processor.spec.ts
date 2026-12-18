import { SemanticEnhanceProcessor, SYSTEM_PROMPT } from './semantic-enhance.processor';

describe('SemanticEnhanceProcessor prompt', () => {
  const proc = new SemanticEnhanceProcessor({} as any, {} as any, {} as any, {} as any, {} as any);

  it('includes enum values in the prompt', () => {
    const prompt = (proc as any).buildPrompt({
      httpMethod: 'GET',
      path: '/orders',
      parameters: [
        { name: 'status', location: 'query', dataType: 'string', required: false, originalDescription: 'Filter by status',
          schemaDetail: { anyOf: [{ type: 'string', enum: ['draft', 'confirmed', 'shipped'] }, { type: 'null' }] } },
      ],
    });
    expect(prompt).toContain('allowed: draft | confirmed | shipped');
  });

  it('tells the model not to invent values', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Only describe parameters, values and capabilities that appear in the definition. Never invent enum values, fields or behaviours that are not in it.',
    );
  });
});
