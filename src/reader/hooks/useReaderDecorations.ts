import {useCallback, useRef, useState} from 'react';
import {sameSelection, selectionAnnotation} from '../../annotations/annotationAnchors';
import {annotationKey, pageNoteColor, type AnnotationKey, type Bookmark, type ReaderAnnotation} from '../../annotations/annotationModels';
import {
    addOrReplaceAnnotation,
    addOrReplaceBookmark,
    importAnnotations,
    removeAnnotation,
    removeBookmark,
    setAnnotationTag,
} from '../../annotations/annotationStore';
import type {DocumentSession} from '../../documents/documentModels';
import type {PersistenceApi} from '../../persistence/persistenceApi';

type UseReaderDecorationsInput = {
    activeSession: DocumentSession | null;
    persistence: PersistenceApi;
};

type AnnotationInput = Pick<
    ReaderAnnotation,
    'page' | 'type' | 'color' | 'text' | 'quote' | 'areas'
> & {
    tagIds?: number[];
};

function normalizeAnnotation(annotation: ReaderAnnotation): ReaderAnnotation {
    return {
        ...annotation,
        tagIds: annotation.tagIds ?? [],
    };
}

export function useReaderDecorations({
                                         activeSession,
                                         persistence,
                                     }: UseReaderDecorationsInput) {
    const loadVersions = useRef(new Map<string, number>());
    const privacyVersions = useRef(new Map<string, number>());
    const [bookmarksByDocument, setBookmarksByDocument] = useState<Record<string, Bookmark[]>>({});
    const [annotationsByDocument, setAnnotationsByDocument] = useState<Record<string, ReaderAnnotation[]>>({});
    // Respond to another gesture immediately, even before React commits the first write.
    const annotationsRef = useRef(annotationsByDocument);
    const annotationLoads = useRef(new Map<string, Promise<void>>());
    const lastDraftTime = useRef(0);
    const creating = useRef(new Set<{
        key: string; input: AnnotationInput; draftKey?: string; result: Promise<ReaderAnnotation | undefined>;
    }>());

    const changeAnnotations = useCallback((key: string, change: (items: ReaderAnnotation[]) => ReaderAnnotation[]) => {
        const current = annotationsRef.current;
        annotationsRef.current = {...current, [key]: change(current[key] ?? [])};
        setAnnotationsByDocument(annotationsRef.current);
    }, []);

    const loadAnnotations = useCallback((key: string) => {
        const loading = annotationLoads.current.get(key);
        if (loading) return loading;
        const initial = annotationsRef.current[key];
        const request = persistence.listAnnotations(key).then(items => {
            if (annotationLoads.current.get(key) !== request || annotationsRef.current[key] !== initial) return;
            changeAnnotations(key, current => [...items.map(normalizeAnnotation), ...current.filter(item => item.id === null)]);
        }).finally(() => {
            if (annotationLoads.current.get(key) === request) annotationLoads.current.delete(key);
        });
        annotationLoads.current.set(key, request);
        return request;
    }, [changeAnnotations, persistence]);

    const loadDocumentDecorations = useCallback(
        async (documentKey: string) => {
            const version = (loadVersions.current.get(documentKey) ?? 0) + 1;
            loadVersions.current.set(documentKey, version);
            const [bookmarks] = await Promise.all([
                persistence.listBookmarks(documentKey),
                loadAnnotations(documentKey),
            ]);
            if (loadVersions.current.get(documentKey) !== version) return;

            setBookmarksByDocument((current) => ({...current, [documentKey]: bookmarks}));
        },
        [persistence, loadAnnotations],
    );

    const forgetDocumentDecorations = useCallback((documentKeys: string[]) => {
        for (const key of documentKeys) {
            loadVersions.current.set(key, (loadVersions.current.get(key) ?? 0) + 1);
            privacyVersions.current.set(key, (privacyVersions.current.get(key) ?? 0) + 1);
        }
        const excluded = new Set(documentKeys);
        setBookmarksByDocument((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !excluded.has(key))));
        for (const key of documentKeys) annotationLoads.current.delete(key);
        for (const task of creating.current) if (excluded.has(task.key)) creating.current.delete(task);
        annotationsRef.current = Object.fromEntries(Object.entries(annotationsRef.current).filter(([key]) => !excluded.has(key)));
        setAnnotationsByDocument(annotationsRef.current);
    }, []);

    const addBookmarkForActivePage = useCallback(async () => {
        if (!activeSession) {
            return;
        }

        const now = new Date().toISOString();
        const privacy = privacyVersions.current.get(activeSession.documentKey) ?? 0;
        const saved = await persistence.saveBookmark({
            id: null,
            documentKey: activeSession.documentKey,
            page: activeSession.page,
            title: `Page ${activeSession.page}`,
            note: null,
            createdAt: now,
            updatedAt: now,
        });
        if ((privacyVersions.current.get(activeSession.documentKey) ?? 0) !== privacy) return;

        setBookmarksByDocument((current) => ({
            ...current,
            [activeSession.documentKey]: addOrReplaceBookmark(
                current[activeSession.documentKey] ?? [],
                saved,
            ),
        }));
    }, [activeSession, persistence]);

    const updateBookmarkForDocument = useCallback(
        async (
            documentKey: string,
            bookmark: Bookmark,
            updates: Pick<Bookmark, 'title' | 'note'>,
        ) => {
            if (bookmark.id === null) {
                return undefined;
            }

            const normalizedTitle = updates.title.trim();
            const normalizedNote = updates.note?.trim() || null;

            if (
                !normalizedTitle ||
                (normalizedTitle === bookmark.title && normalizedNote === bookmark.note)
            ) {
                return bookmark;
            }

            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            const saved = await persistence.saveBookmark({
                ...bookmark,
                title: normalizedTitle,
                note: normalizedNote,
                updatedAt: new Date().toISOString(),
            });
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return undefined;

            setBookmarksByDocument((current) => {
                const bookmarks = current[documentKey];

                if (!bookmarks) {
                    return current;
                }

                return {
                    ...current,
                    [documentKey]: addOrReplaceBookmark(bookmarks, saved),
                };
            });

            return saved;
        },
        [persistence],
    );

    const renameBookmarkForDocument = useCallback(
        (documentKey: string, bookmark: Bookmark, title: string) =>
            updateBookmarkForDocument(documentKey, bookmark, {
                title,
                note: bookmark.note,
            }),
        [updateBookmarkForDocument],
    );

    const deleteBookmarkForDocument = useCallback(
        async (documentKey: string, bookmarkId: number) => {
            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            await persistence.deleteBookmark(bookmarkId);
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return;
            setBookmarksByDocument((current) => {
                const bookmarks = current[documentKey];

                if (!bookmarks) {
                    return current;
                }

                return {
                    ...current,
                    [documentKey]: removeBookmark(bookmarks, bookmarkId),
                };
            });
        },
        [persistence],
    );

    const updateAnnotationForDocument = useCallback(
        async (documentKey: string, annotation: ReaderAnnotation, updates: Partial<Pick<ReaderAnnotation, 'type' | 'color' | 'text'>>) => {
            // Styling an unsaved note must not create an empty persisted copy.
            if (annotation.id === null) {
                const styled = {...annotation, ...updates};
                changeAnnotations(documentKey, items => items.map(item =>
                    annotationKey(item) === annotationKey(annotation) ? styled : item));
                return styled;
            }
            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            const {tagIds: _tagIds, ...annotationWithoutTags} = annotation;
            const saved = await persistence.saveAnnotation({
                ...annotationWithoutTags,
                ...updates,
                updatedAt: new Date().toISOString(),
            });
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return undefined;
            const normalized = normalizeAnnotation(saved);

            changeAnnotations(documentKey, items => addOrReplaceAnnotation(items, normalized));
            return normalized;
        },
        [changeAnnotations, persistence],
    );

    const saveAnnotationForActiveDocument = useCallback(
        async (input: AnnotationInput, draft?: ReaderAnnotation) => {
            if (!activeSession) return undefined;
            const key = activeSession.documentKey;
            const privacy = privacyVersions.current.get(key) ?? 0;
            const isCurrent = () => (privacyVersions.current.get(key) ?? 0) === privacy;
            for (const task of creating.current) {
                if (task.key !== key) continue;
                if ((draft && draft.createdAt === task.draftKey) || sameSelection(task.input, input)) return task.result;
            }

            const save = async () => {
                const loading = annotationLoads.current.get(key);
                if (loading) await loading;
                else if (input.areas.length && !annotationsRef.current[key]) await loadAnnotations(key);
                if (!isCurrent()) return undefined;

                if (input.areas.length) {
                    const existing = selectionAnnotation((annotationsRef.current[key] ?? []).filter(item => item.id !== null), input);
                    if (existing) {
                        // Opening a note must never replace its text, tags or colour with selection defaults.
                        if (draft) throw new Error('所选位置已有笔记，请先打开原笔记。');
                        if (input.type === 'note' || existing.color === input.color) return existing;
                        return updateAnnotationForDocument(key, existing, {color: input.color});
                    }
                }

                const now = new Date().toISOString();
                const saved = await persistence.saveAnnotation({
                    ...input, id: null, documentKey: key, createdAt: draft?.createdAt ?? now, updatedAt: now,
                });
                if (!isCurrent()) return undefined;
                const normalized = normalizeAnnotation(saved);
                changeAnnotations(key, items => addOrReplaceAnnotation(
                    draft ? removeAnnotation(items, annotationKey(draft)) : items, normalized,
                ));
                return normalized;
            };

            if (!input.areas.length && !draft) return save();
            const task = {key, input, draftKey: draft?.createdAt, result: save()};
            creating.current.add(task);
            try {
                return await task.result;
            } finally {
                creating.current.delete(task);
            }
        },
        [activeSession, changeAnnotations, loadAnnotations, persistence, updateAnnotationForDocument],
    );

    const beginNote = useCallback(async (input: Pick<AnnotationInput, 'page' | 'areas' | 'quote' | 'color'>) => {
        if (!activeSession) return undefined;
        const key = activeSession.documentKey;
        const privacy = privacyVersions.current.get(key) ?? 0;
        if (annotationLoads.current.has(key) || !annotationsRef.current[key]) await loadAnnotations(key);
        if ((privacyVersions.current.get(key) ?? 0) !== privacy) return undefined;

        const items = annotationsRef.current[key] ?? [];
        const existing = input.areas.length
            ? selectionAnnotation(items, {...input, type: 'note'})
            : items.find(item => item.id === null && item.page === input.page && !item.areas.length);
        if (existing) return existing;

        lastDraftTime.current = Math.max(Date.now(), lastDraftTime.current + 1);
        const now = new Date(lastDraftTime.current).toISOString();
        const draft: ReaderAnnotation = {
            ...input, documentKey: key, type: 'note', id: null, text: null, tagIds: [],
            createdAt: now, updatedAt: now,
        };
        changeAnnotations(key, current => addOrReplaceAnnotation(current, draft));
        return draft;
    }, [activeSession, changeAnnotations, loadAnnotations]);

    const addPageNote = useCallback(() => beginNote({
        page: activeSession?.page ?? 1, color: pageNoteColor, quote: null, areas: [],
    }), [activeSession, beginNote]);

    const toggleAnnotationTagForDocument = useCallback(
        async (documentKey: string, annotationId: AnnotationKey, tagId: number, selected: boolean) => {
            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            if (typeof annotationId === 'number') {
                if (selected) await persistence.detachAnnotationTag(annotationId, tagId);
                else await persistence.attachAnnotationTag(annotationId, tagId);
            }
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return;

            changeAnnotations(documentKey, items => setAnnotationTag(items, annotationId, tagId, !selected));
        },
        [changeAnnotations, persistence],
    );

    const deleteAnnotationForDocument = useCallback(
        async (documentKey: string, annotationId: AnnotationKey) => {
            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            if (typeof annotationId === 'number') await persistence.deleteAnnotation(annotationId);
            else if (!annotationsRef.current[documentKey]?.some(item => annotationKey(item) === annotationId)) return;
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return;
            changeAnnotations(documentKey, items => removeAnnotation(items, annotationId));
        },
        [changeAnnotations, persistence],
    );

    const importAnnotationsForDocument = useCallback(
        async (documentKey: string, json: string) => {
            if (!json.trim()) return;
            const privacy = privacyVersions.current.get(documentKey) ?? 0;
            const imported = importAnnotations(json);
            const savedAnnotations = await Promise.all(
                imported.map((annotation) =>
                    persistence.saveAnnotation({
                        ...annotation,
                        id: null,
                        documentKey,
                        tagIds: annotation.tagIds ?? [],
                        updatedAt: new Date().toISOString(),
                    }),
                ),
            );
            if ((privacyVersions.current.get(documentKey) ?? 0) !== privacy) return;

            changeAnnotations(documentKey, items =>
                savedAnnotations.map(normalizeAnnotation).reduce(addOrReplaceAnnotation, items),
            );
        },
        [changeAnnotations, persistence],
    );

    return {
        annotationsByDocument,
        bookmarksByDocument,
        addBookmarkForActivePage,
        addPageNote,
        beginNote,
        deleteBookmarkForDocument,
        deleteAnnotationForDocument,
        importAnnotationsForDocument,
        loadDocumentDecorations,
        forgetDocumentDecorations,
        renameBookmarkForDocument,
        saveAnnotationForActiveDocument,
        toggleAnnotationTagForDocument,
        updateAnnotationForDocument,
        updateBookmarkForDocument,
    };
}
