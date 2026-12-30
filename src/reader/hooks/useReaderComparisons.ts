import {useCallback, useLayoutEffect, useState} from 'react';
import type {DocumentSession} from '../../documents/documentModels';
import {createSessionId} from '../../documents/documentSessionStore';
import type {LibraryService} from '../../library/libraryService';

export type ReferenceSource = {kind: 'current'} | {kind: 'paper'; paperId: string} | {kind: 'file'; file: File};
export type FitMode = 'width' | 'page' | null;

export type ReaderComparison = {
    reference: ReferenceSource;
    referencePage: number;
    referenceZoom: number;
    referenceFit: FitMode;
    primaryZoom?: number;
    primaryFit: FitMode;
    pageOffset: number | null;
    swapped: boolean;
    split: number;
    sidebarOpen: boolean;
};

type Changes = Partial<Omit<ReaderComparison, 'reference'>>;

export type ComparisonControls = {
    state?: ReaderComparison;
    currentUrl?: string;
    select(source: ReferenceSource): void;
    update(changes: Changes): void;
    close(): void;
};

// One comparison belongs to its primary PDF session. Only the reference and view
// settings survive a tab change. No PDF URLs, paper contents or notes are cached here.
export function useReaderComparisons(sessions: DocumentSession[], active: DocumentSession | null,
                                     library?: LibraryService, currentUrl?: string) {
    const [entries, setEntries] = useState(new Map<string, ReaderComparison>());
    const activeId = active?.id;
    const state = activeId ? entries.get(activeId) : undefined;

    useLayoutEffect(() => {
        if (!entries.size) return;
        const live = new Set(sessions.map(session => session.id));
        if ([...entries.keys()].some(id => !live.has(id))) {
            setEntries(previous => new Map([...previous].filter(([id]) => live.has(id))));
        }
    }, [sessions, entries]);

    useLayoutEffect(() => library?.onLocked(ids => {
        const locked = new Set(ids);
        const closed = new Set(ids.map(id => createSessionId(`paper:${id}`)));
        setEntries(previous => {
            const next = new Map(previous);
            for (const [id, entry] of previous) {
                const ref = entry.reference;
                if (closed.has(id) || (ref.kind === 'paper' && locked.has(ref.paperId))) next.delete(id);
            }
            return next.size === previous.size ? previous : next;
        });
    }), [library]);

    const attach = useCallback((id: string, reference: ReferenceSource) => {
        const paperId = reference.kind === 'paper' ? reference.paperId : undefined;
        const paper = paperId ? library?.getPaper(paperId) : undefined;
        if (paperId && !paper) return;
        const opened = reference.kind === 'current' ? sessions.find(item => item.id === id)
            : paperId ? sessions.find(item => item.source.kind === 'library' && item.source.paperId === paperId) : undefined;
        setEntries(previous => {
            const old = previous.get(id);
            if (old?.reference.kind === 'paper' && old.reference.paperId === paperId) return previous;
            if (old?.reference.kind === 'current' && reference.kind === 'current') return previous;
            return new Map(previous).set(id, {
                reference, referencePage: opened?.page ?? paper?.lastPage ?? 1, referenceZoom: 1,
                referenceFit: 'width', primaryFit: 'width', pageOffset: null,
                swapped: false, split: 50, sidebarOpen: false,
                ...(old && {
                    primaryFit: old.primaryFit, primaryZoom: old.primaryZoom, swapped: old.swapped,
                    split: old.split, sidebarOpen: old.sidebarOpen,
                }),
            });
        });
    }, [library, sessions]);

    const reference = state?.reference;
    const update = useCallback((changes: Changes) => {
        if (!activeId || !reference) return;
        setEntries(previous => {
            const current = previous.get(activeId);
            if (!current || current.reference !== reference) return previous;
            const keys = Object.keys(changes) as (keyof Changes)[];
            if (keys.every(key => current[key] === changes[key])) return previous;
            return new Map(previous).set(activeId, {...current, ...changes});
        });
    }, [activeId, reference]);

    const close = useCallback(() => {
        if (!activeId) return;
        setEntries(previous => {
            if (previous.get(activeId)?.reference !== reference) return previous;
            const next = new Map(previous);
            next.delete(activeId);
            return next;
        });
    }, [activeId, reference]);

    const comparison: ComparisonControls = {
        state, update, close, currentUrl,
        select: source => { if (activeId) attach(activeId, source); },
    };
    return {comparison, attach};
}
