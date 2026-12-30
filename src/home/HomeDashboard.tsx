import {
    type ChangeEventHandler,
    type DragEventHandler,
    type ReactNode,
    type SetStateAction,
    useCallback,
    useMemo,
    useRef,
    useState,
} from 'react';
import type {FavoriteDocument} from '../favorites/favoriteModels';
import {type Paper, paperDocumentKey} from '../library/libraryModels';
import type {BookmarkDashboard, PersistedDocument} from '../persistence/persistenceApi';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import type {Tag} from '../tags/tagModels';
import {TagManager} from '../tags/TagManager';
import {HomeActionNotice} from './HomeActionNotice';
import {HomeBlankPage, isHomeBlankPageId} from './HomeBlankPage';
import {HomeAssistPanel} from './HomeAssistPanel';
import {HomeBookmarksWorkspace} from './HomeBookmarksWorkspace';
import type {BookmarkDeleteResult, BookmarkManagementRecord, BookmarkUpdateInput,} from './bookmarkManagementUtils';
import {HomeFavoriteFilesWorkspace} from './HomeFavoriteFilesWorkspace';
import {HomeFavorites} from './HomeFavorites';
import {HomeQuickStart} from './HomeQuickStart';
import {findResumeDocument, HomeResume} from './HomeResume';
import {HomeRecentFiles} from './HomeRecentFiles';
import {HomeRecentFilesWorkspace} from './HomeRecentFilesWorkspace';
import {HomeSidebar, type HomeSidebarPage, type HomeSidebarProps} from './HomeSidebar';
import {HomeStatusBar} from './HomeStatusBar';
import {HomeTopBar} from './HomeTopBar';
import {HomeWelcomeBanner} from './HomeWelcomeBanner';
import type {HomeTaskStatus} from './homeTypes';
import './homeOverview.css';

const noop = () => undefined;

type HomeNoticeState = {
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirm?(): void;
};

type HomeDashboardProps = {
    themeSwitcher?: ReactNode;
    workspaceContent?: ReactNode;
    preferences?: ReaderPreferences;
    preferencesReady?: boolean;
    preferencesDisabled?: boolean;
    onSavePreferences?(preferences: ReaderPreferences): void | Promise<void>;
    onImportFolder?(): void | Promise<void>;
    onOpenAi?(): void;
    recentDocuments: PersistedDocument[];
    favoriteDocuments: FavoriteDocument[];
    libraryPapers?: readonly Paper[];
    bookmarkDashboard?: BookmarkDashboard | null;
    bookmarkDashboardLoading?: boolean;
    bookmarkDashboardError?: string | null;
    availableTags?: Tag[];
    activeSidebarPage?: HomeSidebarPage;
    counts?: HomeSidebarProps['counts'];
    taskStatus?: HomeTaskStatus;
    tagPersistence: Parameters<typeof TagManager>[0]['persistence'];
    onTagsChange(update: SetStateAction<Tag[]>): void;
    onOpenTagDocument(
        documentKey: string,
        documentPath: string | null,
        page: number,
        documentMissing: boolean,
    ): void | Promise<void>;
    onOpenPdf(): void | Promise<unknown>;
    onDropPdf: DragEventHandler<HTMLElement>;
    onDropPaths?(paths: string[]): void | Promise<void>;
    onBrowserFileChange: ChangeEventHandler<HTMLInputElement>;
    onReopenRecentDocument(document: PersistedDocument): void | Promise<void | boolean>;
    onLocateFile?(document: Pick<PersistedDocument, 'documentKey' | 'path'>): void | Promise<void>;
    onOpenFavoriteDocument?(document: FavoriteDocument): boolean | void | Promise<boolean | void>;
    canOpenBookmark?(bookmark: BookmarkManagementRecord): boolean;
    onOpenBookmark?(bookmark: BookmarkManagementRecord): void | Promise<void>;
    onUpdateBookmark?(
        bookmark: BookmarkManagementRecord,
        updates: BookmarkUpdateInput,
    ): Promise<void>;
    onDeleteBookmarks?(
        bookmarks: BookmarkManagementRecord[],
    ): Promise<BookmarkDeleteResult>;
    onRefreshBookmarks?(): void | Promise<void>;
    onToggleFavorite(documentKey: string, favorite: boolean): void | Promise<void>;
    onBatchUnfavorite?(documentKeys: string[]): Promise<string[]>;
    onToggleDocumentTag(document: PersistedDocument, tag: Tag, selected: boolean): void | Promise<void>;
    onRemoveRecentDocuments(documents: PersistedDocument[]): void | Promise<void>;
    onClearRecentDocuments(): void | Promise<void>;
    canOpenNativePdf?(): boolean;
    onOpenGlobalSearch?(): void;
    onOpenImport?(): void;
    onOpenCompare?(): void;
    onOpenAnnotations?(): void;
    onOpenBookmarks?(): void;
    onOpenHome?(): void;
    onOpenRecentFiles?(): void;
    onOpenFavoriteFiles?(): void;
    onOpenSessionRestore?(): void;
    onOpenMyDocuments?(): void;
    onOpenFolders?(): void;
    onOpenNotes?(): void;
    onOpenManuscripts?(): void;
    onOpenFullTextSearch?(): void;
    onOpenShortcutSettings?(): void;
    onSetupFileAssociation?(): void | Promise<void>;
    onCheckUpdates?(): void | Promise<void>;
    onOpenSettings(): void;
    onOpenTags(): void;
};

export function HomeDashboard({
                                  themeSwitcher,
                                  workspaceContent,
                                  preferences = defaultReaderPreferences,
                                  preferencesReady = true,
                                  preferencesDisabled = false,
                                  onSavePreferences = noop,
                                  onImportFolder,
                                  onOpenAi,
                                  recentDocuments,
                                  favoriteDocuments,
                                  libraryPapers,
                                  bookmarkDashboard = null,
                                  bookmarkDashboardLoading = false,
                                  bookmarkDashboardError = null,
                                  availableTags = [],
                                  activeSidebarPage = 'home',
                                  counts = {
                                      recentFiles: recentDocuments.length,
                                      favoriteFiles: favoriteDocuments.length,
                                      restorableSessions: recentDocuments.length,
                                  },
                                  taskStatus = 'idle',
                                  tagPersistence,
                                  onTagsChange,
                                  onOpenTagDocument,
                                  onOpenPdf,
                                  onDropPdf,
                                  onDropPaths,
                                  onBrowserFileChange,
                                  onReopenRecentDocument,
                                  onLocateFile,
                                  onOpenFavoriteDocument,
                                  canOpenBookmark = () => true,
                                  onOpenBookmark = noop,
                                  onUpdateBookmark = async () => undefined,
                                  onDeleteBookmarks = async () => ({succeededIds: [], failedIds: []}),
                                  onRefreshBookmarks = noop,
                                  onToggleFavorite,
                                  onBatchUnfavorite,
                                  onToggleDocumentTag,
                                  onRemoveRecentDocuments,
                                  onClearRecentDocuments,
                                  canOpenNativePdf = () => true,
                                  onOpenGlobalSearch = noop,
                                  onOpenImport = noop,
                                  onOpenCompare = noop,
                                  onOpenAnnotations = noop,
                                  onOpenBookmarks = noop,
                                  onOpenHome = noop,
                                  onOpenRecentFiles = noop,
                                  onOpenFavoriteFiles = noop,
                                  onOpenSessionRestore = noop,
                                  onOpenMyDocuments = noop,
                                  onOpenFolders = noop,
                                  onOpenNotes = noop,
                                  onOpenManuscripts,
                                  onOpenFullTextSearch = noop,
                                  onOpenShortcutSettings,
                                  onSetupFileAssociation,
                                  onCheckUpdates,
                                  onOpenSettings,
                                  onOpenTags,
                              }: HomeDashboardProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [notice, setNotice] = useState<HomeNoticeState | null>(null);
    const homePreferencesDisabled = !preferencesReady || preferencesDisabled;
    const favoriteDocumentKeys = new Set(favoriteDocuments.map((document) => document.documentKey));
    const papersByKey = useMemo(() => new Map((libraryPapers ?? []).map((paper) => [paperDocumentKey(paper.id), paper])), [libraryPapers]);
    const resumeDocument = useMemo(() => findResumeDocument(recentDocuments, papersByKey), [recentDocuments, papersByKey]);
    const openShortcutSettings = onOpenShortcutSettings ?? onOpenSettings;

    const openBrowserFilePicker = useCallback(() => {
        fileInputRef.current?.click();
    }, []);

    const handleOpenPdf = useCallback(() => {
        if (!canOpenNativePdf()) {
            openBrowserFilePicker();
            return;
        }

        try {
            void Promise.resolve(onOpenPdf()).catch(openBrowserFilePicker);
        } catch {
            openBrowserFilePicker();
        }
    }, [canOpenNativePdf, onOpenPdf, openBrowserFilePicker]);

    const showClearRecordNotice = useCallback(() => {
        setNotice({
            title: '清除记录',
            message: '确认清空所有最近阅读记录？此操作不会删除 PDF 文件、收藏或批注。',
            confirmLabel: '清空记录',
            onConfirm: () => {
                setNotice(null);
                void Promise.resolve().then(onClearRecentDocuments).catch(() => {
                    setNotice({title: '清除记录失败', message: '无法清空最近阅读记录，请重试。'});
                });
            },
        });
    }, [onClearRecentDocuments]);

    const showNotice = useCallback((title: string, message: string) => {
        setNotice({title, message});
    }, []);

    const handleLocateFile = useCallback(async (document: Pick<PersistedDocument, 'documentKey' | 'path'>) => {
        try {
            if (!onLocateFile) throw new Error('当前环境不支持定位本地文件，请使用桌面客户端。');
            await onLocateFile(document);
        } catch (error) {
            showNotice('定位文件失败', error instanceof Error ? error.message : String(error));
        }
    }, [onLocateFile, showNotice]);

    const updateHomePreferences = async (updates: Partial<ReaderPreferences>) => {
        if (homePreferencesDisabled) return;

        try {
            await onSavePreferences({...preferences, ...updates});
        } catch {
            showNotice('设置保存失败', '首页显示设置未能保存，请重试。');
        }
    };

    const handleReopen = useCallback(async (document: PersistedDocument) => {
        const failed = () => showNotice('打开失败', '无法打开该文件，请检查文件是否已移动或删除后重试。');
        try {
            const opened = await onReopenRecentDocument(document);
            // Managed documents report their more specific lock/load error in ReaderApp.
            if (opened === false && !document.documentKey.startsWith('paper:')) failed();
        } catch {
            failed();
        }
    }, [onReopenRecentDocument, showNotice]);

    const handleOpenFavoriteDocument = useCallback(
        async (document: FavoriteDocument) => {
            if (!onOpenFavoriteDocument) {
                showNotice('无法打开收藏文件', '该收藏文件暂无可打开的本地路径。');
                return;
            }

            try {
                const opened = await onOpenFavoriteDocument(document);

                if (opened === false) {
                    showNotice('无法打开收藏文件', '该收藏文件暂无可打开的本地路径。');
                }
            } catch {
                showNotice('无法打开收藏文件', '该收藏文件暂无可打开的本地路径。');
            }
        },
        [onOpenFavoriteDocument, showNotice],
    );

    const handleSetupFileAssociation = useCallback(() => {
        if (onSetupFileAssociation) {
            void onSetupFileAssociation();
            return;
        }

        showNotice(
            '文件关联不可用',
            '当前环境不支持自动设置文件关联，请在系统设置中关联 PDF。',
        );
    }, [onSetupFileAssociation, showNotice]);

    const blockHomeDrop: DragEventHandler<HTMLElement> = useCallback((event) => {
        event.preventDefault();
        event.stopPropagation();
    }, []);

    const homeContent = (
        <div className="home-content home-overview-content" onDragOver={blockHomeDrop} onDrop={blockHomeDrop}>
            <div className="home-primary">
                {preferencesReady && preferences.homeWelcomeEnabled ? (
                    <HomeWelcomeBanner
                        compact={recentDocuments.length > 0}
                        disabled={homePreferencesDisabled}
                        onClose={() => void updateHomePreferences({homeWelcomeEnabled: false})}
                    />
                ) : null}
                <div className={resumeDocument ? 'home-start has-resume' : 'home-start'}>
                    {resumeDocument && <HomeResume
                        key={resumeDocument.documentKey}
                        document={resumeDocument}
                        paper={papersByKey.get(resumeDocument.documentKey)}
                        onOpen={handleReopen}
                    />}
                    <HomeQuickStart
                        compact={Boolean(resumeDocument)}
                        onOpenPdf={handleOpenPdf}
                        onDropPdf={onDropPdf}
                        onDropPaths={onDropPaths}
                        onRejectDrop={(message) => showNotice('无法打开文件', message)}
                        onOpenFolder={onImportFolder ? () => void onImportFolder() : onOpenFolders}
                    />
                </div>
                <HomeRecentFiles
                    documents={recentDocuments}
                    papersByKey={papersByKey}
                    tags={availableTags}
                    viewMode={preferences.homeRecentViewMode}
                    viewModeDisabled={homePreferencesDisabled}
                    onViewModeChange={(homeRecentViewMode) => void updateHomePreferences({homeRecentViewMode})}
                    favoriteDocumentKeys={favoriteDocumentKeys}
                    onOpenAll={onOpenRecentFiles}
                    onClearRecords={showClearRecordNotice}
                    onReopenDocument={handleReopen}
                    onToggleFavorite={onToggleFavorite}
                    onLocateFile={handleLocateFile}
                    onRemoveRecent={async (document) => {
                        try {
                            await onRemoveRecentDocuments([document]);
                        } catch {
                            showNotice('移除记录失败', '无法移除这条最近阅读记录，请重试。');
                        }
                    }}
                />
                <HomeFavorites
                    documents={favoriteDocuments}
                    onOpenAll={onOpenFavoriteFiles}
                    onOpenDocument={handleOpenFavoriteDocument}
                    onToggleFavorite={onToggleFavorite}
                />
            </div>
            <HomeAssistPanel
                quickTipsEnabled={preferencesReady && preferences.homeQuickTipsEnabled}
                desktopIntegrationEnabled={preferencesReady && preferences.homeDesktopIntegrationEnabled}
                disabled={homePreferencesDisabled}
                onCloseQuickTips={() => void updateHomePreferences({homeQuickTipsEnabled: false})}
                onCloseDesktopIntegration={() => void updateHomePreferences({homeDesktopIntegrationEnabled: false})}
                onOpenGlobalSearch={onOpenGlobalSearch}
                onOpenBookmarks={onOpenBookmarks}
                onOpenAnnotations={onOpenAnnotations}
                onOpenShortcutSettings={openShortcutSettings}
                onSetupFileAssociation={handleSetupFileAssociation}
            />
        </div>
    );

    const recentFilesContent = (
        <div className="home-content home-blank-content">
            <HomeRecentFilesWorkspace
                documents={recentDocuments}
                papersByKey={papersByKey}
                favoriteDocumentKeys={favoriteDocumentKeys}
                tags={availableTags}
                onOpenPdf={handleOpenPdf}
                onReopenDocument={handleReopen}
                onToggleFavorite={onToggleFavorite}
                onToggleDocumentTag={onToggleDocumentTag}
                onLocateFile={handleLocateFile}
                onRemoveRecentDocuments={onRemoveRecentDocuments}
                onClearRecentDocuments={onClearRecentDocuments}
                onOpenTags={onOpenTags}
            />
        </div>
    );

    const favoriteFilesContent = (
        <div className="home-content home-blank-content">
            <HomeFavoriteFilesWorkspace
                documents={favoriteDocuments}
                papersByKey={papersByKey}
                tags={availableTags}
                onOpenPdf={handleOpenPdf}
                onOpenDocument={handleOpenFavoriteDocument}
                onToggleFavorite={onToggleFavorite}
                onBatchUnfavorite={onBatchUnfavorite}
                onLocateFile={handleLocateFile}
                onOpenTags={onOpenTags}
            />
        </div>
    );

    const bookmarksContent = (
        <div className="home-content bookmark-management-home-content">
            <HomeBookmarksWorkspace
                dashboard={bookmarkDashboard}
                loading={bookmarkDashboardLoading}
                error={bookmarkDashboardError}
                canOpenBookmark={canOpenBookmark}
                onOpenPdf={handleOpenPdf}
                onOpenBookmark={onOpenBookmark}
                onUpdateBookmark={onUpdateBookmark}
                onDeleteBookmarks={onDeleteBookmarks}
                onRefresh={onRefreshBookmarks}
            />
        </div>
    );

    const tagsContent = (
        <div className="home-content home-tags-content">
            <TagManager
                persistence={tagPersistence}
                onTagsChange={onTagsChange}
                onOpenDocument={onOpenTagDocument}
            />
        </div>
    );

    const mainContent =
        workspaceContent ? <div
            className="home-content home-research-content">{workspaceContent}</div> : activeSidebarPage === 'recentFiles' ? (
            recentFilesContent
        ) : activeSidebarPage === 'favoriteFiles' ? (
            favoriteFilesContent
        ) : activeSidebarPage === 'bookmarks' ? (
            bookmarksContent
        ) : activeSidebarPage === 'tags' ? (
            tagsContent
        ) : isHomeBlankPageId(activeSidebarPage) ? (
            <div className="home-content home-blank-content">
                <HomeBlankPage page={activeSidebarPage}/>
            </div>
        ) : (
            homeContent
        );

    return (
        <div className="home-dashboard-shell">
            <HomeTopBar
                themeSwitcher={themeSwitcher}
                onOpenPdf={handleOpenPdf}
                onOpenGlobalSearch={onOpenGlobalSearch}
                onOpenImport={onOpenImport}
                onOpenCompare={onOpenCompare}
                onOpenAnnotations={onOpenAnnotations}
                onOpenBookmarks={onOpenBookmarks}
                onOpenSettings={onOpenSettings}
            />
            <input
                ref={fileInputRef}
                className="file-picker-input"
                aria-label="选择 PDF 文件"
                type="file"
                accept="application/pdf,.pdf"
                tabIndex={-1}
                onChange={onBrowserFileChange}
            />
            <section className="home-dashboard" aria-label="SmartReader 首页内容">
                <HomeSidebar
                    activePage={activeSidebarPage}
                    counts={counts}
                    onOpenHome={onOpenHome}
                    onOpenRecentFiles={onOpenRecentFiles}
                    onOpenFavoriteFiles={onOpenFavoriteFiles}
                    onOpenSessionRestore={onOpenSessionRestore}
                    onOpenMyDocuments={onOpenMyDocuments}
                    onOpenFolders={onOpenFolders}
                    onOpenTags={onOpenTags}
                    onOpenNotes={onOpenNotes}
                    onOpenManuscripts={onOpenManuscripts}
                    onOpenFullTextSearch={onOpenFullTextSearch}
                    onOpenAnnotations={onOpenAnnotations}
                    onOpenBookmarks={onOpenBookmarks}
                    onOpenCompare={onOpenCompare}
                    onOpenAi={onOpenAi}
                    onOpenSettings={onOpenSettings}
                />
                <div className="home-main" style={{zoom: preferences.homeZoom}}>{mainContent}</div>
            </section>
            <HomeStatusBar
                scale={preferences.homeZoom}
                disabled={homePreferencesDisabled}
                taskStatus={taskStatus}
                onScaleChange={(homeZoom) => void updateHomePreferences({homeZoom})}
                onCheckUpdates={onCheckUpdates}
            />
            {notice ? (
                <HomeActionNotice
                    key={notice.title}
                    title={notice.title}
                    message={notice.message}
                    confirmLabel={notice.confirmLabel}
                    onConfirm={notice.onConfirm}
                    onClose={() => setNotice(null)}
                />
            ) : null}
        </div>
    );
}
