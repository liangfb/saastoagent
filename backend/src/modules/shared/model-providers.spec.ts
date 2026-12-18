import { bedrockProviderSettings } from './model-providers';

describe('bedrockProviderSettings', () => {
  it('uses the AWS default credential chain (Pod Identity / IRSA) when no static keys are configured', () => {
    const s = bedrockProviderSettings('us-west-2');
    expect(s.region).toBe('us-west-2');
    expect(s.accessKeyId).toBeUndefined();
    expect(s.secretAccessKey).toBeUndefined();
    expect(typeof s.credentialProvider).toBe('function');
  });

  it('treats empty-string keys as not configured', () => {
    const s = bedrockProviderSettings('us-west-2', '', '');
    expect(s.accessKeyId).toBeUndefined();
    expect(typeof s.credentialProvider).toBe('function');
  });

  it('uses explicit static keys when both are provided', () => {
    const s = bedrockProviderSettings('eu-west-1', 'AKIAEXAMPLE', 'secret');
    expect(s).toEqual({ region: 'eu-west-1', accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' });
    expect(s.credentialProvider).toBeUndefined();
  });

  it('defaults the region to us-east-1', () => {
    expect(bedrockProviderSettings(undefined).region).toBe('us-east-1');
  });
});
