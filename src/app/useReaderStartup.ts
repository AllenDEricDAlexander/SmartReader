import {type SetStateAction, useCallback, useEffect, useRef, useState} from 'react';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import type {CacheStats, PersistenceApi} from '../persistence/persistenceApi';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {loadStartupPreferences, type StartupPreferences} from '../preferences/startupPreferences';
import type {Tag} from '../tags/tagModels';
import {desktopRecords} from './readerCollections';

const defaultCacheStats: CacheStats = {
    usedBytes: 0,
    totalBytes: 5 * 1024 ** 3,
    fileCount: 0,
};

export function useReaderStartup(
    persistence: PersistenceApi,
    desktop: Pick<PersistenceApi, 'listFavoriteDocuments'>,
    managed: boolean,
    startupPreferences?: StartupPreferences,
) {
    const [readerPreferences, setReaderPreferences] = useState(startupPreferences?.preferences ?? defaultReaderPreferences);
    const [preferencesLoaded, setPreferencesLoaded] = useState(Boolean(startupPreferences));
    const [preferencesLoadSucceeded, setPreferencesLoadSucceeded] = useState(Boolean(startupPreferences && !startupPreferences.error));
    const [themeError, setThemeError] = useState<string | null>(startupPreferences?.error ?? null);
    const [favoriteDocuments, setFavorites] = useState<FavoriteDocument[]>([]);
    const [availableTags, setTags] = useState<Tag[]>([]);
    const [cacheStats, setCacheStats] = useState(defaultCacheStats);
    const favoriteRevision = useRef(0);
    const setFavoriteDocuments = useCallback((update: SetStateAction<FavoriteDocument[]>) => {
        favoriteRevision.current++;
        setFavorites(update);
    }, []);
    const tagRevision = useRef(0);
    const setAvailableTags = useCallback((update: SetStateAction<Tag[]>) => {
        tagRevision.current++;
        setTags(update);
    }, []);

    useEffect(() => {
        let cancelled = false;
        const revision = tagRevision.current;
        // StrictMode may retire a mount immediately. Start IPC only after that cleanup.
        queueMicrotask(() => {
            if (cancelled) return;
            if (!startupPreferences) {
                setPreferencesLoadSucceeded(false);
                void loadStartupPreferences(persistence).then(({preferences, error}) => {
                    if (cancelled) return;
                    setReaderPreferences(preferences);
                    setPreferencesLoadSucceeded(!error);
                    setThemeError(error);
                    setPreferencesLoaded(true);
                });
            }

            // A favorite may change before the native list returns. Re-read a
            // superseded snapshot so unrelated favorites are still populated.
            const readFavorites = async () => {
                while (!cancelled) {
                    const current = favoriteRevision.current;
                    try {
                        const favorites = await desktop.listFavoriteDocuments();
                        if (cancelled) return;
                        if (current !== favoriteRevision.current) continue;
                        setFavorites(managed ? desktopRecords(favorites) : favorites);
                    } catch {
                        // An unavailable native list should not erase local changes.
                    }
                    return;
                }
            };
            void readFavorites();
            void persistence.listTags().then(tags => {
                if (!cancelled && tagRevision.current === revision) setTags(tags);
            }).catch(() => {
                if (!cancelled && tagRevision.current === revision) setTags([]);
            });
            void persistence.loadCacheStats().then(stats => {
                if (!cancelled) setCacheStats(stats);
            }).catch(() => {
                if (!cancelled) setCacheStats(defaultCacheStats);
            });
        });
        return () => { cancelled = true; };
    }, [desktop, managed, persistence, startupPreferences]);

    return {
        readerPreferences, setReaderPreferences, preferencesLoaded, preferencesLoadSucceeded, setPreferencesLoadSucceeded,
        themeError, setThemeError, favoriteDocuments, setFavoriteDocuments, availableTags, setAvailableTags, cacheStats,
    };
}
