import {createContext, type ReactNode, useContext, useEffect, useRef, useState} from 'react';
import {annotationKey, type AnnotationKey, type AnnotationTarget, type MarkupChange, type ReaderAnnotation} from '../../annotations/annotationModels';
import type {DocumentSession} from '../../documents/documentModels';
import {useUpdateBlocker} from '../../updates/updateReadiness';

type Draft = {documentKey: string; text?: string; busy?: boolean; error?: string};
export type ChangeMarkup = (annotation: ReaderAnnotation, change: MarkupChange) => Promise<void>;
type DeleteAnnotation = (documentKey: string, key: AnnotationKey) => void | Promise<void>;
type Drafts = {
    onDeleteAnnotation?: DeleteAnnotation;
    onChangeMarkup?: ChangeMarkup;
    read(note: ReaderAnnotation): Draft | undefined;
    change(note: ReaderAnnotation, text: string | undefined, ifUnchanged?: string): void;
    perform(note: ReaderAnnotation, operation: () => void | Promise<void>, failure: string): Promise<void>;
};

const DraftContext = createContext<Drafts | null>(null);
const keyOf = (note: ReaderAnnotation) => `${note.documentKey}:${annotationKey(note)}`;

/** Edits and pending writes belong to the open PDF, not a particular mount of
 * its sidebar. Closing a tab or locking its folder removes its draft contents. */
type NoteDraftsProps = {
    sessions: DocumentSession[];
    children: ReactNode;
    target?: AnnotationTarget | null;
    onChangeMarkup?: ChangeMarkup;
    onDeleteAnnotation?: DeleteAnnotation;
};

export function NoteDrafts({sessions, children, target, onDeleteAnnotation, onChangeMarkup}: NoteDraftsProps) {
    const [drafts, setDrafts] = useState(new Map<string, Draft>());
    const running = useRef(new Set<string>());
    useUpdateBlocker(() => {
        if (running.current.size) return '有文献笔记或批注正在保存，请等待操作完成后更新。';
        const open = new Set(sessions.map(session => session.documentKey));
        if ([...drafts.values()].some(draft => open.has(draft.documentKey) && draft.text !== undefined)) {
            return '有未保存的文献笔记或备注，请先保存或取消更改后更新。';
        }
    });
    const previous = useRef(target);
    useEffect(() => {
        const last = previous.current;
        previous.current = target;
        if (!last || typeof last.id !== 'string' ||
            (last.documentKey === target?.documentKey && last.id === target.id)) return;
        const draft = drafts.get(`${last.documentKey}:${last.id}`);
        if (!draft?.text?.trim() && !draft?.busy && sessions.some(s => s.documentKey === last.documentKey)) {
            void onDeleteAnnotation?.(last.documentKey, last.id);
        }
    }, [target, drafts, sessions, onDeleteAnnotation]);

    useEffect(() => {
        if (!drafts.size) return;
        const open = new Set(sessions.map(session => session.documentKey));
        if ([...drafts.values()].some(draft => !open.has(draft.documentKey))) {
            setDrafts(current => new Map([...current].filter(([, draft]) => open.has(draft.documentKey))));
        }
    }, [sessions, drafts]);

    function update(note: ReaderAnnotation, change: (draft: Draft) => Draft) {
        const key = keyOf(note);
        setDrafts(current => {
            const draft = change(current.get(key) ?? {documentKey: note.documentKey});
            const next = new Map(current);
            if (draft.text === undefined && !draft.busy && !draft.error) next.delete(key);
            else next.set(key, draft);
            return next;
        });
    }

    const value: Drafts = {
        onChangeMarkup,
        onDeleteAnnotation,
        read: note => drafts.get(keyOf(note)),
        change(note, text, ifUnchanged) {
            update(note, draft => ifUnchanged !== undefined && draft.text !== ifUnchanged
                ? draft : {...draft, text, error: undefined});
        },
        async perform(note, operation, failure) {
            const key = keyOf(note);
            if (running.current.has(key)) return;
            running.current.add(key);
            update(note, draft => ({...draft, busy: true, error: undefined}));
            let error: string | undefined;
            try {
                await operation();
            } catch {
                error = failure;
            } finally {
                running.current.delete(key);
                update(note, draft => draft.busy ? {...draft, busy: false, error} : draft);
            }
        },
    };
    return <DraftContext.Provider value={value}>{children}</DraftContext.Provider>;
}

export function useNoteDrafts() {
    const drafts = useContext(DraftContext);
    if (!drafts) throw new Error('NoteDrafts is required to edit reader notes');
    return drafts;
}

// Clearing the editor does not remove the saved remark until the next save.
export function needsDeleteConfirmation(annotation: ReaderAnnotation, draftText?: string) {
    return Boolean(annotation.text?.trim() || draftText?.trim());
}

// The floating toolbar and sidebar share one write lock per annotation.
export function useMarkupEditor(annotation?: ReaderAnnotation) {
    const drafts = useContext(DraftContext);
    const save = drafts?.onChangeMarkup;
    if (!drafts || !annotation || !save) return;
    const draft = drafts.read(annotation);
    const remove = drafts.onDeleteAnnotation;
    return {
        busy: draft?.busy,
        error: draft?.error,
        hasText: Boolean((draft?.text ?? annotation.text)?.trim()),
        needsDeleteConfirmation: needsDeleteConfirmation(annotation, draft?.text),
        hasUnsavedText: draft?.text !== undefined && draft.text !== (annotation.text ?? ''),
        remove: remove && (() => drafts.perform(annotation, async () => {
            await remove(annotation.documentKey, annotationKey(annotation));
            drafts.change(annotation, undefined);
        }, '删除失败，请重试。')),
        change: (update: MarkupChange) => drafts.perform(annotation, () => save(annotation, update), '标记修改失败，请重试。'),
    };
}
