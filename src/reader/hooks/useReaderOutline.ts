import {useEffect, useState} from 'react';
import type {DocumentSession} from '../../documents/documentModels';
import type {PdfOutlinePersistence, PersistedPdfOutlineItem} from '../../persistence/persistenceApi';
import type {ViewerOutlineItem} from '../../viewer/viewerTypes';
import {type OutlineDraft, outlineTree} from '../outlineEditing';
import {useUpdateBlocker} from '../../updates/updateReadiness';

type OutlineState = {
    custom?: ViewerOutlineItem[] | null;
    savedIndex?: number;
    draft?: OutlineDraft;
    loadFailed?: boolean;
    saving?: boolean;
    saveFailed?: boolean;
};

export type ReaderOutline = OutlineState & {
    load(): void;
    edit(draft?: OutlineDraft): void;
    save(items: PersistedPdfOutlineItem[] | null): void;
};

/** Keep unsaved edits across tab switches, and forget them when the PDF closes or locks. */
export function useReaderOutline(sessions: DocumentSession[], active: DocumentSession | null,
                                 persistence: PdfOutlinePersistence): ReaderOutline | undefined {
    const [states, setStates] = useState(new Map<string, OutlineState>());
    useUpdateBlocker(() => {
        for (const session of sessions) {
            const state = states.get(session.documentKey);
            if (state?.saving) return '有文献目录正在保存，请等待保存完成后更新。';
            if (state?.draft) return '有文献目录正在编辑，请先保存或取消草稿后更新。';
        }
    });
    useEffect(() => {
        if (!states.size) return;
        const keys = new Set(sessions.map(session => session.documentKey));
        if ([...states.keys()].some(key => !keys.has(key))) {
            setStates(current => new Map([...current].filter(([key]) => keys.has(key))));
        }
    }, [sessions, states]);

    if (!active) return;
    const key = active.documentKey;
    const state = states.get(key);

    // A closed and reopened document can have the same key. Only the pending
    // request that still owns this state can publish its result.
    function replace(previous: OutlineState | undefined, next: OutlineState) {
        setStates(current => current.get(key) === previous ? new Map(current).set(key, next) : current);
    }

    return {
        ...state,
        async load() {
            if (state && !state.loadFailed) return;
            const pending = {};
            replace(state, pending);
            try {
                const items = await persistence.loadPdfOutlineOverride(key);
                replace(pending, {custom: items === null ? null : outlineTree(items)});
            } catch {
                replace(pending, {loadFailed: true});
            }
        },
        edit(draft) {
            if (!state?.saving) replace(state, {...state, draft, saveFailed: false});
        },
        async save(items) {
            if (!state?.draft || state.saving) return;
            const pending = {...state, saving: true, saveFailed: false};
            replace(state, pending);
            try {
                const custom = items === null ? null : outlineTree(items);
                await persistence.savePdfOutlineOverride(key, items);
                replace(pending, {custom, savedIndex: items?.length ? state.draft.selected : undefined});
            } catch {
                replace(pending, {...state, saveFailed: true});
            }
        },
    };
}
