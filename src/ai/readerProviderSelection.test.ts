import { describe, expect, it } from 'vitest';
import type { AiProviderProfile, AiSettings } from '../library/libraryModels';
import { resolveReaderProvider } from './readerProviderSelection';

const createProfile = (id: string): AiProviderProfile => ({
  id, name: id, baseUrl: 'https://example.test/v1', model: 'default', models: ['alternative'], savedKey: null,
});
const providers = ['first', 'active', 'conversation'].map(createProfile);
const settings: AiSettings = { providers, activeProviderId: 'active', autoEnrich: false };

describe('resolveReaderProvider', () => {
  it('honors a manual model selection on a locked provider so it can be unlocked in place', () => {
    expect(resolveReaderProvider(settings, ['active', 'conversation'], {
      providerId: 'conversation', model: 'alternative',
    }, { providerId: 'first', model: 'alternative' })).toEqual({ provider: providers[0], model: 'alternative', ready: false });
  });

  it('falls through stale or unavailable selections to a ready provider', () => {
    expect(resolveReaderProvider(settings, ['active', 'conversation'], {
      providerId: 'conversation', model: 'alternative',
    }, { providerId: 'first', model: 'removed' })).toEqual({ provider: providers[2], model: 'alternative', ready: true });
    expect(resolveReaderProvider(settings, ['first', 'active'], {
      providerId: 'conversation', model: 'alternative',
    })).toEqual({ provider: providers[1], model: 'default', ready: true });
    expect(resolveReaderProvider(settings, ['first', 'conversation'], {
      providerId: 'conversation', model: 'removed',
    })).toEqual({ provider: providers[0], model: 'default', ready: true });
  });

  it('shows the first configured provider when every credential is unavailable', () => {
    expect(resolveReaderProvider(settings, [], { providerId: 'conversation', model: 'alternative' }))
      .toEqual({ provider: providers[0], model: 'default', ready: false });
    expect(resolveReaderProvider({ ...settings, providers: [] }, [])).toBeUndefined();
  });
});
