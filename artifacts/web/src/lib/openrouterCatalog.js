import apiServerClient from './apiServerClient.js';
import { getAuthHeaders } from './apiHeaders.js';

function providerName(modelId) {
  const provider = String(modelId || '').split('/')[0] || 'unknown';
  const names = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', deepseek: 'DeepSeek', perplexity: 'Perplexity', deepgram: 'Deepgram' };
  return names[provider] || provider;
}

function microsPerMillionToDollarsPer1k(value) {
  return value == null ? null : value / 1_000_000_000;
}

export async function fetchOpenRouterCatalogModels() {
  const response = await apiServerClient.fetch('/openrouter/model-catalog', { headers: getAuthHeaders() });
  if (!response.ok) throw new Error('Failed to fetch models');
  const data = await response.json();
  return (data.models || []).map((model) => ({
    id: model.modelId,
    name: model.displayName || model.modelId,
    provider: providerName(model.modelId),
    costPer1k: microsPerMillionToDollarsPer1k(model.promptCostMicrosPerMillion),
    availability: model.availability,
    source: model.source,
    context: model.contextTokens,
  }));
}
