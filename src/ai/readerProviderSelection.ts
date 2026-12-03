import { providerModels, type AiModelSelection, type AiProviderProfile, type AiSettings } from '../library/libraryModels';

export type ReaderModelSelection = { providerId: string; model: string };

export function resolveReaderProvider(
  settings: AiSettings,
  keyProviderIds: readonly string[],
  conversationSelection?: AiModelSelection,
  explicitSelection?: ReaderModelSelection | null,
): { provider: AiProviderProfile; model: string; ready: boolean } | undefined {
  const { providers, activeProviderId } = settings;
  const hasKey = (provider: AiProviderProfile) => keyProviderIds.includes(provider.id);
  const explicit = providers.find(({ id }) => id === explicitSelection?.providerId);
  if (explicit && explicitSelection && providerModels(explicit).includes(explicitSelection.model)) {
    return { provider: explicit, model: explicitSelection.model, ready: hasKey(explicit) };
  }

  const conversation = providers.find(({ id }) => id === conversationSelection?.providerId);
  if (conversation && conversationSelection && hasKey(conversation) && providerModels(conversation).includes(conversationSelection.model)) {
    return { provider: conversation, model: conversationSelection.model, ready: true };
  }

  const active = providers.find(({ id }) => id === activeProviderId);
  const provider = (active && hasKey(active) ? active : providers.find(hasKey)) ?? providers[0];
  if (provider) return { provider, model: provider.model.trim(), ready: hasKey(provider) };
}
