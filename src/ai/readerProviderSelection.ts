import {type AiModelSelection, type AiProviderProfile, type AiSettings, providerModels} from '../library/libraryModels';

export type ReaderModelSelection = { providerId: string; model: string };

export function isProviderLocked(provider: AiProviderProfile, keyProviderIds: readonly string[]): boolean {
    return Boolean(provider.savedKey && !keyProviderIds.includes(provider.id));
}

/** Credentials are optional; only an explicitly encrypted credential gates use. */
export function isProviderReady(provider: AiProviderProfile, keyProviderIds: readonly string[]): boolean {
    return !isProviderLocked(provider, keyProviderIds);
}

export function resolveReaderProvider(
    settings: AiSettings,
    keyProviderIds: readonly string[],
    conversationSelection?: AiModelSelection,
    explicitSelection?: ReaderModelSelection | null,
): { provider: AiProviderProfile; model: string; ready: boolean } | undefined {
    const {providers, activeProviderId} = settings;
    const ready = (provider: AiProviderProfile) => isProviderReady(provider, keyProviderIds);
    const explicit = providers.find(({id}) => id === explicitSelection?.providerId);
    if (explicit && explicitSelection && providerModels(explicit).includes(explicitSelection.model)) {
        return {provider: explicit, model: explicitSelection.model, ready: ready(explicit)};
    }

    const conversation = providers.find(({id}) => id === conversationSelection?.providerId);
    if (conversation && conversationSelection && ready(conversation) && providerModels(conversation).includes(conversationSelection.model)) {
        return {provider: conversation, model: conversationSelection.model, ready: true};
    }

    const active = providers.find(({id}) => id === activeProviderId);
    const provider = (active && ready(active) ? active : providers.find(ready)) ?? providers[0];
    if (provider) return {provider, model: provider.model.trim(), ready: ready(provider)};
}
