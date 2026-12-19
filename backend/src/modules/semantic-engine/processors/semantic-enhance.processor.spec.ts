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

describe('SemanticEnhanceProcessor.enhanceOne', () => {
  it('clears requiresManualReview once an enhancement succeeds', async () => {
    const prisma = {
      endpoint: {
        findUnique: jest.fn(async () => ({ id: 'e1', httpMethod: 'GET', path: '/orders', parameters: [], requiresManualReview: true })),
        update: jest.fn(async () => undefined),
      },
      semanticDescription: {
        findFirst: jest.fn(async () => ({ enhancementVersion: 3 })),
        create: jest.fn(async () => undefined),
      },
    };
    const llm = { generateWithConfig: jest.fn(async () => ({ text: '{"enhancedSummary":"List orders","enhancedDescription":"Lists orders."}' })) };
    const proc = new SemanticEnhanceProcessor(prisma as any, {} as any, {} as any, llm as any, {} as any);
    await (proc as any).enhanceOne('e1', { provider: 'bedrock', modelId: 'm' });
    expect(prisma.semanticDescription.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ enhancementVersion: 4 }) }),
    );
    expect(prisma.endpoint.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { requiresManualReview: false } });
  });
});
