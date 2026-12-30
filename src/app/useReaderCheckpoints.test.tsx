import {act, renderHook} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {addDocumentSession, createEmptyDocumentState} from '../documents/documentSessionStore';
import {paperToPersistedDocument} from '../library/readerSessionPersistence';
import {paperFixture} from '../library/libraryUiTestUtils';
import {useReaderCheckpoints} from './useReaderCheckpoints';

function setup() {
    const persistence = {
        saveReaderSession: vi.fn(async () => undefined),
        saveDocument: vi.fn(async () => undefined),
    };
    const documents = addDocumentSession(createEmptyDocumentState(), {kind: 'library', paperId: 'a', name: 'A'});
    const setRecentDocuments = vi.fn();
    const onError = vi.fn();
    const input = {
        persistence, documents, activeDocumentKey: 'paper:a', sidebarOpen: true, managed: true, setRecentDocuments, onError,
    };
    const hook = renderHook(useReaderCheckpoints, {initialProps: input});
    const record = paperToPersistedDocument(paperFixture('a'));
    return {...hook, ...input, record};
}

describe('reader checkpoint scheduling', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('coalesces rapid changes, omits the managed history mirror and reports write failures', async () => {
        const {result, record, setRecentDocuments, persistence, onError} = setup();
        for (let lastPage = 1; lastPage <= 100; lastPage++) result.current.scheduleProgress({...record, lastPage});
        expect(setRecentDocuments).not.toHaveBeenCalled();
        await act(() => vi.runOnlyPendingTimersAsync().then(() => undefined));
        expect(persistence.saveDocument).toHaveBeenCalledExactlyOnceWith({...record, lastPage: 100});
        expect(persistence.saveReaderSession).toHaveBeenCalledOnce();
        persistence.saveDocument.mockRejectedValueOnce(new Error('write failed'));
        result.current.scheduleProgress(record);
        await act(() => vi.runOnlyPendingTimersAsync().then(() => undefined));
        expect(onError).toHaveBeenCalledOnce();
        expect(result.current.sessionRestoreCount).toBe(1);
    });

    it('cancels revoked records and the pending tab list before a window flush, preserving independent desktop saves', async () => {
        const {result, record, persistence, setRecentDocuments} = setup();
        const legacy = {...record, documentKey: 'desktop:/b', path: '/b'};
        result.current.scheduleProgress(record);
        result.current.scheduleProgress(legacy);
        result.current.discardLocked(new Set([record.documentKey]));
        window.dispatchEvent(new Event('beforeunload'));
        expect(persistence.saveDocument).toHaveBeenCalledExactlyOnceWith(legacy);
        expect(setRecentDocuments).toHaveBeenCalledOnce();
        await act(() => vi.runOnlyPendingTimersAsync().then(() => undefined));
        expect(persistence.saveReaderSession).not.toHaveBeenCalled();
        expect(persistence.saveDocument).toHaveBeenCalledOnce();
    });
});
