import {useCallback, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {isNote} from '../annotations/annotationModels';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import {flattenBookmarkDashboard} from '../home/bookmarkManagementUtils';
import type {HomeSidebarPage} from '../home/HomeSidebar';
import type {Paper} from '../library/libraryModels';
import type {BookmarkDashboard, PersistedAnnotationRecord, PersistedDocument, PersistenceApi} from '../persistence/persistenceApi';
import type {AppWorkspace} from './appTypes';
import {
    annotationsForView, bookmarksForView, collectionDemand, desktopRecords,
    favoriteFiles, notesExportSources, recentFiles,
} from './readerCollections';

type CollectionState<T> = {data: T; loading: boolean; error: string | null};

// A fresh request, provider replacement or lock supersedes older reads. A
// bookmark retry keeps the last list visible; failed annotations clear theirs.
function useCollection<T>(read: () => Promise<T>, initial: T, error: string, keepOnFailure: boolean) {
    const generation = useRef(0);
    const [state, setState] = useState<CollectionState<T>>({data: initial, loading: false, error: null});

    useLayoutEffect(() => {
        setState(current => current.data === initial && !current.loading && !current.error
            ? current : {data: initial, loading: false, error: null});
        return () => { generation.current++; };
    }, [read, initial]);

    const refresh = useCallback(async () => {
        const request = ++generation.current;
        setState(current => ({...current, loading: true, error: null}));
        try {
            const data = await read();
            if (request === generation.current) setState({data, loading: false, error: null});
        } catch {
            if (request === generation.current) {
                setState(current => ({data: keepOnFailure ? current.data : initial, loading: false, error}));
            }
        }
    }, [read, error, initial, keepOnFailure]);

    const invalidate = useCallback(() => {
        generation.current++;
        setState(current => current.loading ? {...current, loading: false} : current);
    }, []);

    return {...state, refresh, invalidate};
}

const noAnnotations: PersistedAnnotationRecord[] = [];
type CollectionInput = {
    desktop: Pick<PersistenceApi, 'loadBookmarkDashboard' | 'listAllAnnotations'>;
    papers?: readonly Paper[];
    recent: PersistedDocument[];
    favorites: FavoriteDocument[];
    workspace: AppWorkspace;
    sidebar: HomeSidebarPage;
    searchOpen: boolean;
};

export function useReaderCollections({desktop, papers, recent, favorites, workspace, sidebar, searchOpen}: CollectionInput) {
    const managed = papers !== undefined;
    const demand = collectionDemand(workspace, sidebar, searchOpen);
    const readAnnotations = useCallback(async () => {
        const records = await desktop.listAllAnnotations();
        return managed ? desktopRecords(records) : records;
    }, [desktop, managed]);
    const readBookmarks = useCallback(async () => {
        const dashboard = await desktop.loadBookmarkDashboard();
        if (!managed) return dashboard;
        const groups = dashboard.groups.filter(group => !group.document.documentKey.startsWith('paper:'));
        return {groups, totalBookmarks: groups.reduce((count, group) => count + group.bookmarkCount, 0)};
    }, [desktop, managed]);
    const annotations = useCollection(readAnnotations, noAnnotations, '批注加载失败，请重试。', false);
    const bookmarks = useCollection<BookmarkDashboard | null>(readBookmarks, null, '书签加载失败，请重试。', true);
    const invalidateCollections = useCallback(() => {
        annotations.invalidate();
        bookmarks.invalidate();
    }, [annotations.invalidate, bookmarks.invalidate]);
    const refreshGlobalSearchCollections = useCallback(() => {
        void annotations.refresh();
        void bookmarks.refresh();
    }, [annotations.refresh, bookmarks.refresh]);

    const displayRecentDocuments = useMemo(() => demand.files ? recentFiles(papers, recent) : [],
        [demand.files, papers, recent]);
    const displayFavoriteDocuments = useMemo(() => demand.files ? favoriteFiles(papers, favorites) : [],
        [demand.files, papers, favorites]);
    const displayAnnotations = useMemo(() => demand.annotations ? annotationsForView(papers, annotations.data) : noAnnotations,
        [demand.annotations, papers, annotations.data]);
    const displayBookmarkDashboard = useMemo(() => demand.bookmarks ? bookmarksForView(papers, bookmarks.data) : null,
        [demand.bookmarks, papers, bookmarks.data]);
    const globalSearchBookmarks = useMemo(() => searchOpen ? flattenBookmarkDashboard(displayBookmarkDashboard) : [],
        [searchOpen, displayBookmarkDashboard]);
    const noteExportSources = useMemo(() => demand.notes && papers
        ? notesExportSources(papers, displayAnnotations, displayBookmarkDashboard) : [],
        [demand.notes, papers, displayAnnotations, displayBookmarkDashboard]);
    const notes = useMemo(() => demand.notes ? displayAnnotations.filter(isNote) : [], [demand.notes, displayAnnotations]);

    return {
        displayRecentDocuments, displayFavoriteDocuments, displayAnnotations, displayBookmarkDashboard,
        globalSearchBookmarks, noteExportSources, notes, invalidateCollections, refreshGlobalSearchCollections,
        refreshBookmarkDashboard: bookmarks.refresh, refreshGlobalSearchAnnotations: annotations.refresh,
        bookmarkDashboardLoading: bookmarks.loading, bookmarkDashboardError: bookmarks.error,
        annotationsLoading: annotations.loading, globalSearchAnnotationError: annotations.error,
    };
}
