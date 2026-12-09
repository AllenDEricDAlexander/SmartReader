import {describe, expect, it} from 'vitest';
import type {AiProviderProfile, AiSettings} from '../library/libraryModels';
import {isProviderLocked, isProviderReady, resolveReaderProvider} from './readerProviderSelection';

const createProfile = (id: string): AiProviderProfile => ({
    id, name: id, baseUrl: 'https://example.test/v1', model: 'default', models: ['alternative'], savedKey: null,
});
const providers = ['first', 'active', 'conversation'].map(createProfile);
const settings: AiSettings = {providers, activeProviderId: 'active', autoEnrich: false};
const lockedProviders = providers.map((provider) => ({
    ...provider,
    savedKey: {salt: 'fixture-salt', encrypted: {iv: 'fixture-iv', data: 'fixture-data'}},
}));
const lockedSettings = {...settings, providers: lockedProviders};

describe('resolveReaderProvider', () => {
    it('honors a manual model selection on a locked provider so it can be unlocked in place', () => {
        expect(resolveReaderProvider(lockedSettings, ['active', 'conversation'], {
            providerId: 'conversation', model: 'alternative',
        }, {providerId: 'first', model: 'alternative'})).toEqual({
            provider: lockedProviders[0],
            model: 'alternative',
            ready: false
        });
    });

    it('falls through stale or unavailable selections to a ready provider', () => {
        expect(resolveReaderProvider(settings, ['active', 'conversation'], {
            providerId: 'conversation', model: 'alternative',
        }, {providerId: 'first', model: 'removed'})).toEqual({
            provider: providers[2],
            model: 'alternative',
            ready: true
        });
        expect(resolveReaderProvider(lockedSettings, ['first', 'active'], {
            providerId: 'conversation', model: 'alternative',
        })).toEqual({provider: lockedProviders[1], model: 'default', ready: true});
        expect(resolveReaderProvider(lockedSettings, ['first', 'conversation'], {
            providerId: 'conversation', model: 'removed',
        })).toEqual({provider: lockedProviders[0], model: 'default', ready: true});
    });

    it('shows the first configured provider when every encrypted credential is locked', () => {
        expect(resolveReaderProvider(lockedSettings, [], {providerId: 'conversation', model: 'alternative'}))
            .toEqual({provider: lockedProviders[0], model: 'default', ready: false});
        expect(resolveReaderProvider({...settings, providers: []}, [])).toBeUndefined();
    });

    it('considers keyless providers ready and retains conversation, active and manual priority', () => {
        expect(isProviderLocked(providers[0], [])).toBe(false);
        expect(isProviderReady(providers[0], [])).toBe(true);
        expect(isProviderLocked(lockedProviders[0], [])).toBe(true);
        expect(isProviderReady(lockedProviders[0], ['first'])).toBe(true);
        expect(resolveReaderProvider(settings, [], {providerId: 'conversation', model: 'alternative'}))
            .toEqual({provider: providers[2], model: 'alternative', ready: true});
        expect(resolveReaderProvider(settings, ['first']))
            .toEqual({provider: providers[1], model: 'default', ready: true});
        expect(resolveReaderProvider(settings, ['active'], undefined, {providerId: 'first', model: 'alternative'}))
            .toEqual({provider: providers[0], model: 'alternative', ready: true});
        expect(resolveReaderProvider({...settings, activeProviderId: null}, []))
            .toEqual({provider: providers[0], model: 'default', ready: true});
    });
});
