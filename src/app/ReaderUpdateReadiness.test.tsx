import {act, fireEvent, render, renderHook, screen} from '@testing-library/react';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {ReaderAnnotation} from '../annotations/annotationModels';
import {CommandRegistry} from '../commands/commandRegistry';
import {addDocumentSession, createEmptyDocumentState} from '../documents/documentSessionStore';
import {paperFixture} from '../library/libraryUiTestUtils';
import {paperToPersistedDocument} from '../library/readerSessionPersistence';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {NoteDrafts, useNoteDrafts} from '../reader/annotations/NoteDrafts';
import {useReaderOutline} from '../reader/hooks/useReaderOutline';
import {SettingsWorkspace} from '../settings/SettingsWorkspace';
import {prepareUpdateInstall, type UpdateBlocker, UpdateReadinessContext} from '../updates/updateReadiness';
import {useReaderCheckpoints} from './useReaderCheckpoints';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return {promise, resolve};
}

function createBlockers() {
    const blockers = new Set<UpdateBlocker>();
    const wrapper = ({children}: {children: ReactNode}) => (
        <UpdateReadinessContext.Provider value={blockers}>{children}</UpdateReadinessContext.Provider>
    );
    const prepare = () => prepareUpdateInstall({
        blockers, flushBooks: async () => undefined, flushCheckpoints: async () => undefined,
    });
    return {blockers, wrapper, prepare};
}

function createCheckpoints() {
    const documents = addDocumentSession(createEmptyDocumentState(), {kind: 'library', paperId: 'test', name: 'Synthetic PDF'});
    const persistence = {
        saveReaderSession: vi.fn(async (): Promise<void> => undefined),
        saveDocument: vi.fn(async (): Promise<void> => undefined),
    };
    const onError = vi.fn();
    const hook = renderHook(useReaderCheckpoints, {initialProps: {
        persistence, documents, activeDocumentKey: 'paper:test', sidebarOpen: true, managed: true,
        setRecentDocuments: vi.fn(), onError,
    }});
    const record = paperToPersistedDocument(paperFixture('test'));
    return {...hook, persistence, onError, record};
}

afterEach(() => vi.useRealTimers());

describe('reader update readiness', () => {
    it('waits for an in-flight page write, a newer queued page and the queued reader session before install', async () => {
        vi.useFakeTimers();
        const {result, persistence, record} = createCheckpoints();
        const first = deferred();
        const latest = deferred();
        const session = deferred();
        persistence.saveDocument.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
        persistence.saveReaderSession.mockReturnValueOnce(session.promise);
        act(() => {
            result.current.handleDocumentOpened(record);
            result.current.scheduleProgress({...record, lastPage: 2});
        });
        const install = vi.fn();
        const installing = prepareUpdateInstall({blockers: [], flushBooks: async () => undefined,
            flushCheckpoints: result.current.flushCheckpoints,
        }).then(install);
        expect(persistence.saveDocument).toHaveBeenCalledOnce();
        expect(install).not.toHaveBeenCalled();
        await act(async () => first.resolve());
        expect(persistence.saveDocument).toHaveBeenLastCalledWith({...record, lastPage: 2});
        expect(persistence.saveReaderSession).not.toHaveBeenCalled();
        await act(async () => latest.resolve());
        expect(persistence.saveReaderSession).toHaveBeenCalledOnce();
        expect(install).not.toHaveBeenCalled();
        session.resolve();
        await installing;
        expect(install).toHaveBeenCalledOnce();
    });

    it('blocks on failed checkpoint writes and retries the latest uncommitted value', async () => {
        vi.useFakeTimers();
        const {result, persistence, onError, record} = createCheckpoints();
        persistence.saveDocument.mockRejectedValueOnce(new Error('synthetic internal details'));
        act(() => result.current.scheduleProgress({...record, lastPage: 2}));
        const prepare = () => prepareUpdateInstall({blockers: [], flushBooks: async () => undefined,
            flushCheckpoints: result.current.flushCheckpoints,
        });
        await expect(prepare()).rejects.toThrow('阅读会话或进度保存失败');
        expect(onError).toHaveBeenCalledWith('阅读进度保存失败，请重试。');
        expect(persistence.saveReaderSession).not.toHaveBeenCalled();
        await expect(prepare()).resolves.toBeUndefined();
        expect(persistence.saveDocument).toHaveBeenCalledTimes(2);
        expect(persistence.saveDocument).toHaveBeenLastCalledWith({...record, lastPage: 2});
        expect(persistence.saveReaderSession).toHaveBeenCalledOnce();
    });

    it('never resubmits a failed private checkpoint after its document is locked', async () => {
        vi.useFakeTimers();
        const {result, persistence, record} = createCheckpoints();
        persistence.saveDocument.mockRejectedValueOnce(new Error('synthetic write failure'));
        act(() => result.current.scheduleProgress({...record, lastPage: 2}));
        await expect(result.current.flushCheckpoints()).rejects.toThrow();
        act(() => result.current.discardLocked(new Set([record.documentKey])));
        await expect(result.current.flushCheckpoints()).resolves.toBeUndefined();
        expect(persistence.saveDocument).toHaveBeenCalledOnce();
        expect(persistence.saveReaderSession).not.toHaveBeenCalled();
    });

    it('does not restore a recent entry the user removed after a checkpoint failed', async () => {
        vi.useFakeTimers();
        const {result, persistence, record} = createCheckpoints();
        persistence.saveDocument.mockRejectedValueOnce(new Error('synthetic write failure'));
        act(() => result.current.scheduleProgress({...record, lastPage: 2}));
        await expect(result.current.flushCheckpoints()).rejects.toThrow();
        act(() => result.current.discardProgress(new Set([record.documentKey])));
        await expect(result.current.flushCheckpoints()).resolves.toBeUndefined();
        expect(persistence.saveDocument).toHaveBeenCalledOnce();
        expect(persistence.saveReaderSession).toHaveBeenCalledOnce();
    });

    it('blocks on an outline draft retained when the reader workspace is hidden and unblocks on cancellation', async () => {
        const {wrapper, prepare} = createBlockers();
        const {sessions} = addDocumentSession(createEmptyDocumentState(), {kind: 'library', paperId: 'test', name: 'Test'});
        const persistence = {
            loadPdfOutlineOverride: vi.fn(async () => null), savePdfOutlineOverride: vi.fn(async () => undefined),
        };
        const initialProps: {active: typeof sessions[number] | null} = {active: sessions[0]};
        const {result, rerender} = renderHook(({active}) =>
            useReaderOutline(sessions, active, persistence), {initialProps, wrapper});
        act(() => result.current!.edit({rows: [{title: 'Draft', page: '1', depth: 0}], selected: 0}));
        rerender({active: null});
        await expect(prepare()).rejects.toThrow('文献目录正在编辑');
        rerender({active: sessions[0]});
        act(() => result.current!.edit());
        await expect(prepare()).resolves.toBeUndefined();
    });

    it('keeps a dirty settings draft protected while the user views the version page', async () => {
        const {wrapper, prepare} = createBlockers();
        const onSave = vi.fn(async () => undefined);
        render(<SettingsWorkspace commandRegistry={new CommandRegistry()} preferences={defaultReaderPreferences}
            openSessionCount={0} recentDocumentCount={0} initialSection="appearance" onClose={vi.fn()} onSave={onSave}/>, {wrapper});
        fireEvent.click(screen.getByRole('button', {name: defaultReaderPreferences.theme === 'dark' ? '亮色' : '暗色'}));
        fireEvent.click(screen.getByRole('button', {name: '版本信息'}));
        await expect(prepare()).rejects.toThrow('设置有未保存的更改');
        fireEvent.click(screen.getByRole('button', {name: '外观'}));
        await act(async () => fireEvent.click(screen.getByRole('button', {name: '保存设置'})));
        expect(onSave).toHaveBeenCalledOnce();
        await expect(prepare()).resolves.toBeUndefined();
    });

    it('protects an unsaved note retained outside the reader and releases its blocker on discard', async () => {
        const {blockers, prepare} = createBlockers();
        const {sessions} = addDocumentSession(createEmptyDocumentState(), {kind: 'library', paperId: 'test', name: 'Test'});
        const note: ReaderAnnotation = {
            id: 1, documentKey: 'paper:test', page: 1, type: 'note', color: '#38bdf8',
            text: 'Saved', quote: null, areas: [], createdAt: '2026-12-01', updatedAt: '2026-12-01',
        };
        const wrapper = ({children}: {children: ReactNode}) => (
            <UpdateReadinessContext.Provider value={blockers}>
                <NoteDrafts sessions={sessions}>
                    {children}
                </NoteDrafts>
            </UpdateReadinessContext.Provider>
        );
        const {result} = renderHook(useNoteDrafts, {wrapper});
        act(() => result.current.change(note, 'Edited'));
        await expect(prepare()).rejects.toThrow('有未保存的文献笔记或备注');
        act(() => result.current.change(note, undefined));
        await expect(prepare()).resolves.toBeUndefined();
    });
});
