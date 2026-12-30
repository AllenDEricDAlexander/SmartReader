import {describe, expect, it} from 'vitest';
import {defaultReaderPreferences, mergeReaderPreferences} from './preferencesStore';

describe('preferencesStore', () => {
    it('merges stored preferences over defaults', () => {
        expect(
            mergeReaderPreferences({
                sessionRestoreEnabled: false,
                defaultZoomMode: 'fit-page',
                shortcuts: {'file.open': 'Meta+Shift+O'},
            }),
        ).toEqual({
            ...defaultReaderPreferences,
            sessionRestoreEnabled: false,
            defaultZoomMode: 'fit-page',
            shortcuts: {
                ...defaultReaderPreferences.shortcuts,
                'file.open': 'Meta+Shift+O',
            },
        });
    });

    it('defaults restore scope and preserves stored restore scope', () => {
        expect(mergeReaderPreferences(null).restoreScope).toBe('all');
        expect(mergeReaderPreferences({restoreScope: 'active'}).restoreScope).toBe('active');
    });

    it('enables startup update checks by default, preserves a saved false, and rejects invalid values', () => {
        expect(defaultReaderPreferences.checkUpdatesOnStartup).toBe(true);
        expect(mergeReaderPreferences(null).checkUpdatesOnStartup).toBe(true);
        expect(mergeReaderPreferences({theme: 'dark'}).checkUpdatesOnStartup).toBe(true);
        expect(mergeReaderPreferences({checkUpdatesOnStartup: false}).checkUpdatesOnStartup).toBe(false);
        expect(mergeReaderPreferences({checkUpdatesOnStartup: true}).checkUpdatesOnStartup).toBe(true);
        for (const invalid of [null, 'false', 0, {}, []]) {
            expect(mergeReaderPreferences(JSON.parse(JSON.stringify({checkUpdatesOnStartup: invalid})))
                .checkUpdatesOnStartup).toBe(true);
        }
    });

    it('defaults home display preferences for older settings and preserves saved choices', () => {
        expect(mergeReaderPreferences(null)).toMatchObject({
            homeWelcomeEnabled: true,
            homeQuickTipsEnabled: true,
            homeDesktopIntegrationEnabled: true,
            homeZoom: 1.25,
            homeRecentViewMode: 'list',
        });
        expect(mergeReaderPreferences({homeWelcomeEnabled: false, homeRecentViewMode: 'cards'}))
            .toMatchObject({homeWelcomeEnabled: false, homeRecentViewMode: 'cards'});
        expect(mergeReaderPreferences(JSON.parse('{"homeWelcomeEnabled":null,"homeRecentViewMode":"unknown"}')))
            .toMatchObject({homeWelcomeEnabled: true, homeRecentViewMode: 'list'});
    });

    it('preserves the dismissed home cards and home zoom while rejecting invalid saved values', () => {
        expect(mergeReaderPreferences({
            homeQuickTipsEnabled: false, homeDesktopIntegrationEnabled: false, homeZoom: 1.5,
        })).toMatchObject({homeQuickTipsEnabled: false, homeDesktopIntegrationEnabled: false, homeZoom: 1.5});
        for (const homeZoom of [0.25, 3]) {
            expect(mergeReaderPreferences({homeZoom}).homeZoom).toBe(homeZoom);
        }
        for (const homeZoom of [null, '150%', 0, 3.1]) {
            expect(mergeReaderPreferences(JSON.parse(JSON.stringify({
                homeQuickTipsEnabled: null, homeDesktopIntegrationEnabled: 'false', homeZoom,
            })))).toMatchObject({homeQuickTipsEnabled: true, homeDesktopIntegrationEnabled: true, homeZoom: 1.25});
        }
    });

    it.each(['light', 'dark', 'eye-care'] as const)('preserves the saved %s theme', (theme) => {
        expect(mergeReaderPreferences({theme}).theme).toBe(theme);
    });

    it('uses the light theme for older or unsupported preferences', () => {
        expect(mergeReaderPreferences(null).theme).toBe('light');
        expect(mergeReaderPreferences(undefined).theme).toBe('light');
        expect(mergeReaderPreferences({sessionRestoreEnabled: false}).theme).toBe('light');
        expect(mergeReaderPreferences(JSON.parse('{"theme":"sepia"}')).theme).toBe('light');
        expect(mergeReaderPreferences(JSON.parse('{"theme":null}')).theme).toBe('light');
    });
});
