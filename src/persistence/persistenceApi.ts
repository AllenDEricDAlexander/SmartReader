import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import type {CreateTagInput, MergeTagsInput, Tag, TagDashboard} from '../tags/tagModels';

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export type PersistedDocument = {
    documentKey: string;
    path: string | null;
    displayName: string;
    fileSize: number | null;
    modifiedAt: string | null;
    pageCount: number | null;
    lastPage: number;
    progress: number;
    missing: boolean;
    lastOpenedAt: string | null;
    tagIds: number[];
};

export type PersistedHistory = {
    currentPage: number;
    backStack: number[];
    forwardStack: number[];
};

export type PersistedSessionTab = {
    documentKey: string;
    tabOrder: number;
    page: number;
    zoom: number;
    history: PersistedHistory;
};

export type PersistedReaderSession = {
    activeDocumentKey: string | null;
    sidebarOpen: boolean;
    tabs: PersistedSessionTab[];
};

/** Preorder, with top-level entries at depth 0. A group has no target page. */
export type PersistedPdfOutlineItem = {
    title: string;
    page: number | null;
    depth: number;
};

export type PdfOutlinePersistence = {
    /** null selects the embedded outline. An empty list deliberately hides it. */
    loadPdfOutlineOverride(documentKey: string): Promise<PersistedPdfOutlineItem[] | null>;
    savePdfOutlineOverride(documentKey: string, items: PersistedPdfOutlineItem[] | null): Promise<void>;
};

export type PersistedBookmark = {
    id: number | null;
    documentKey: string;
    page: number;
    title: string;
    note: string | null;
    createdAt: string;
    updatedAt: string;
};

export type PersistedBookmarkRecord = PersistedBookmark & {
    documentDisplayName: string | null;
    documentPath: string | null;
    documentMissing: boolean;
};

export type BookmarkDashboardDocument = {
    documentKey: string;
    displayName: string;
    path: string | null;
    missing: boolean;
    fileSize: number | null;
    pageCount: number | null;
};

export type BookmarkDashboardGroup = {
    document: BookmarkDashboardDocument;
    bookmarkCount: number;
    bookmarks: PersistedBookmark[];
};

export type BookmarkDashboard = {
    totalBookmarks: number;
    groups: BookmarkDashboardGroup[];
};

export type PersistedHighlightArea = {
    pageIndex: number;
    top: number;
    left: number;
    height: number;
    width: number;
};

export type PersistedAnnotation = {
    id: number | null;
    documentKey: string;
    page: number;
    type: 'highlight' | 'underline' | 'note';
    color: string;
    text: string | null;
    quote: string | null;
    areas: PersistedHighlightArea[];
    tagIds?: number[];
    createdAt: string;
    updatedAt: string;
};

export type PersistedAnnotationRecord = PersistedAnnotation & {
    documentDisplayName: string | null;
    documentPath: string | null;
    documentMissing: boolean;
};

export type CacheStats = {
    usedBytes: number;
    totalBytes: number;
    fileCount: number;
};

export type CorePersistenceApi = PdfOutlinePersistence & {
    /** Wait for reader changes already submitted to the persistence adapter. */
    flushPendingWrites?(): Promise<void>;
    getDocument?(documentKey: string): Promise<PersistedDocument | null>;
    saveDocument(document: PersistedDocument): Promise<void>;
    listRecentDocuments(): Promise<PersistedDocument[]>;
    removeRecentDocument(documentKey: string): Promise<void>;
    clearRecentDocuments(): Promise<void>;
    saveReaderSession(session: PersistedReaderSession): Promise<void>;
    loadReaderSession(): Promise<PersistedReaderSession | null>;
    saveBookmark(bookmark: PersistedBookmark): Promise<PersistedBookmark>;
    listBookmarks(documentKey: string): Promise<PersistedBookmark[]>;
    listAllBookmarks(): Promise<PersistedBookmarkRecord[]>;
    loadBookmarkDashboard(): Promise<BookmarkDashboard>;
    deleteBookmark(id: number): Promise<void>;
    saveAnnotation(annotation: PersistedAnnotation): Promise<PersistedAnnotation>;
    listAnnotations(documentKey: string): Promise<PersistedAnnotation[]>;
    listAllAnnotations(): Promise<PersistedAnnotationRecord[]>;
    deleteAnnotation(id: number): Promise<void>;
    savePreferences(preferences: ReaderPreferences): Promise<void>;
    loadPreferences(): Promise<ReaderPreferences | null>;
    loadCacheStats(): Promise<CacheStats>;
};

export type FavoritesTagsPersistenceApi = {
    setDocumentFavorite(documentKey: string, favorite: boolean): Promise<void>;
    listFavoriteDocuments(): Promise<FavoriteDocument[]>;
    createTag(input: CreateTagInput): Promise<Tag>;
    renameTag(id: number, name: string): Promise<Tag>;
    deleteTag(id: number): Promise<void>;
    mergeTags(input: MergeTagsInput): Promise<Tag>;
    listTags(): Promise<Tag[]>;
    loadTagDashboard(): Promise<TagDashboard>;
    attachDocumentTag(documentKey: string, tagId: number): Promise<void>;
    detachDocumentTag(documentKey: string, tagId: number): Promise<void>;
    attachAnnotationTag(annotationId: number, tagId: number): Promise<void>;
    detachAnnotationTag(annotationId: number, tagId: number): Promise<void>;
};

export type PersistenceApi = CorePersistenceApi & FavoritesTagsPersistenceApi;

export function createPersistenceApi(invoke: Invoke = tauriInvoke): PersistenceApi {
    return {
        getDocument(documentKey) {
            return invoke<PersistedDocument | null>('get_document', {documentKey});
        },
        saveDocument(document) {
            return invoke<void>('save_document', {document});
        },
        listRecentDocuments() {
            return invoke<PersistedDocument[]>('list_recent_documents');
        },
        removeRecentDocument(documentKey) {
            return invoke<void>('remove_recent_document', {documentKey});
        },
        clearRecentDocuments() {
            return invoke<void>('clear_recent_documents');
        },
        saveReaderSession(session) {
            return invoke<void>('save_reader_session', {session});
        },
        loadReaderSession() {
            return invoke<PersistedReaderSession | null>('load_reader_session');
        },
        loadPdfOutlineOverride(documentKey) {
            return invoke<PersistedPdfOutlineItem[] | null>('load_pdf_outline_override', {documentKey});
        },
        savePdfOutlineOverride(documentKey, items) {
            return invoke<void>('save_pdf_outline_override', {documentKey, items});
        },
        saveBookmark(bookmark) {
            return invoke<PersistedBookmark>('save_bookmark', {bookmark});
        },
        listBookmarks(documentKey) {
            return invoke<PersistedBookmark[]>('list_bookmarks', {documentKey});
        },
        listAllBookmarks() {
            return invoke<PersistedBookmarkRecord[]>('list_all_bookmarks');
        },
        loadBookmarkDashboard() {
            return invoke<BookmarkDashboard>('load_bookmark_dashboard');
        },
        deleteBookmark(id) {
            return invoke<void>('delete_bookmark', {id});
        },
        saveAnnotation(annotation) {
            return invoke<PersistedAnnotation>('save_annotation', {annotation});
        },
        listAnnotations(documentKey) {
            return invoke<PersistedAnnotation[]>('list_annotations', {documentKey});
        },
        listAllAnnotations() {
            return invoke<PersistedAnnotationRecord[]>('list_all_annotations');
        },
        deleteAnnotation(id) {
            return invoke<void>('delete_annotation', {id});
        },
        savePreferences(preferences) {
            return invoke<void>('save_preferences', {preferences});
        },
        loadPreferences() {
            return invoke<ReaderPreferences | null>('load_preferences');
        },
        loadCacheStats() {
            return invoke<CacheStats>('load_cache_stats');
        },
        setDocumentFavorite(documentKey, favorite) {
            return invoke<void>('set_document_favorite', {documentKey, favorite});
        },
        listFavoriteDocuments() {
            return invoke<FavoriteDocument[]>('list_favorite_documents');
        },
        createTag(input) {
            return invoke<Tag>('create_tag', {input});
        },
        renameTag(id, name) {
            return invoke<Tag>('rename_tag', {id, name});
        },
        deleteTag(id) {
            return invoke<void>('delete_tag', {id});
        },
        mergeTags(input) {
            return invoke<Tag>('merge_tags', {input});
        },
        listTags() {
            return invoke<Tag[]>('list_tags');
        },
        loadTagDashboard() {
            return invoke<TagDashboard>('load_tag_dashboard');
        },
        attachDocumentTag(documentKey, tagId) {
            return invoke<void>('attach_document_tag', {documentKey, tagId});
        },
        detachDocumentTag(documentKey, tagId) {
            return invoke<void>('detach_document_tag', {documentKey, tagId});
        },
        attachAnnotationTag(annotationId, tagId) {
            return invoke<void>('attach_annotation_tag', {annotationId, tagId});
        },
        detachAnnotationTag(annotationId, tagId) {
            return invoke<void>('detach_annotation_tag', {annotationId, tagId});
        },
    };
}
