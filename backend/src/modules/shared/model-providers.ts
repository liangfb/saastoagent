import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createAmazonBedrock, type AmazonBedrockProviderSettings } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

/**
 * Vercel AI SDK model provider factories.
 * Each function creates a model instance that can be passed to Mastra Agent.
 */

export function createAnthropicModel(modelId: string, apiKey?: string) {
  const provider = createAnthropic({ apiKey });
  return provider(modelId);
}

export function createOpenAIModel(modelId: string, apiKey?: string) {
  const provider = createOpenAI({ apiKey });
  return provider(modelId);
}

/**
 * Bedrock provider settings. Static keys are used only when both are
 * configured; otherwise credentials come from the AWS default provider chain
 * (EKS Pod Identity / IRSA / instance role), so no long-lived keys are needed.
 */
export function bedrockProviderSettings(
  region?: string,
  accessKeyId?: string,
  secretAccessKey?: string,
): AmazonBedrockProviderSettings {
  const resolvedRegion = region || 'us-east-1';
  if (accessKeyId && secretAccessKey) {
    return { region: resolvedRegion, accessKeyId, secretAccessKey };
  }
  return { region: resolvedRegion, credentialProvider: fromNodeProviderChain() };
}

export function createBedrockModel(
  modelId: string,
  region?: string,
  accessKeyId?: string,
  secretAccessKey?: string,
) {
  const provider = createAmazonBedrock(bedrockProviderSettings(region, accessKeyId, secretAccessKey));
  return provider(modelId);
}
