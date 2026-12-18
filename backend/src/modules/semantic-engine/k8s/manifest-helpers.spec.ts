import { loadCredentialSecret } from './manifest-helpers';

describe('loadCredentialSecret', () => {
  it('tags the secret data with a non-secret version (credential id + last update)', async () => {
    const updatedAt = new Date('2026-12-18T10:00:00.000Z');
    const prisma = {
      credential: {
        findUnique: jest.fn(async () => ({
          id: 'cred-1',
          authType: 'bearer_token',
          config: { token: 's3cret' },
          updatedAt,
        })),
      },
    };
    const out = await loadCredentialSecret(prisma as any, 'cred-1');
    expect(out).toEqual({
      authType: 'bearer_token',
      data: { BEARER_TOKEN: 's3cret' },
      version: 'cred-1:2026-12-18T10:00:00.000Z',
    });
  });
});
