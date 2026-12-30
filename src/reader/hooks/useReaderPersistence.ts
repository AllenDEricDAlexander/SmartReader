import {useMemo} from 'react';
import {createPersistenceApi, type PersistenceApi} from '../../persistence/persistenceApi';
import {createTauriBridge, type TauriBridge} from '../../platform/tauriBridge';
import {desktopRecords} from '../../app/readerCollections';
import {useResearch} from '../../app/ResearchContext';
import {createLibraryPersistence} from '../../library/libraryPersistence';

type UseReaderPersistenceInput = {
    bridge?: TauriBridge;
    persistence?: PersistenceApi;
};

export function useReaderPersistence({
                                         bridge: providedBridge,
                                         persistence: providedPersistence,
                                     }: UseReaderPersistenceInput) {
    const defaultBridge = useMemo(() => createTauriBridge(), []);
    const defaultPersistence = useMemo(() => createPersistenceApi(), []);
    const research = useResearch();
    const bridge = providedBridge ?? defaultBridge;
    const basePersistence = providedPersistence ?? defaultPersistence;
    const persistence = useMemo(() => research
        ? createLibraryPersistence(basePersistence, research.library) : basePersistence, [basePersistence, research]);
    // Cross-document read models join the current library view themselves.
    // They must not request a second, eagerly cloned copy of every managed record.
    const sessionReads = useMemo(() => research ? {
        listRecentDocuments: async () => desktopRecords(await basePersistence.listRecentDocuments()),
        loadReaderSession: () => persistence.loadReaderSession(),
    } : basePersistence, [research, persistence, basePersistence]);
    return {bridge, persistence, sessionReads, desktopRecordsApi: basePersistence};
}
