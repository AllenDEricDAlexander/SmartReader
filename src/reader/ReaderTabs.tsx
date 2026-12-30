import {BookOpenText, FilePlus2, FileText, House, Settings, X} from 'lucide-react';
import {type ChangeEventHandler, useCallback, useEffect, useRef} from 'react';
import type {DocumentSession} from '../documents/documentModels';

export type ReaderTabsProps = {
    sessions: DocumentSession[];
    activeSessionId: string | null;
    homeActive: boolean;
    books?: {id: string; title: string; select(): void; close(): void}[];
    activeBookId?: string;
    settingsOpen?: boolean;
    settingsActive?: boolean;
    onOpenSettings?(): void;
    onCloseSettings?(): void;
    canOpenNativePdf(): boolean;
    onOpenHome(): void;
    onOpenPdf(): boolean | void | Promise<boolean | void>;
    onBrowserFileChange: ChangeEventHandler<HTMLInputElement>;
    onSelectSession(sessionId: string): void;
    onCloseSession(sessionId: string): void;
};

export function ReaderTabs({
                               sessions,
                               activeSessionId,
                               homeActive,
                               books = [],
                               activeBookId,
                               settingsOpen = false,
                               settingsActive = false,
                               onOpenSettings,
                               onCloseSettings,
                               canOpenNativePdf,
                               onOpenHome,
                               onOpenPdf,
                               onBrowserFileChange,
                               onSelectSession,
                               onCloseSession,
                           }: ReaderTabsProps) {
    const homeButtonRef = useRef<HTMLButtonElement>(null);
    const settingsButtonRef = useRef<HTMLButtonElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const tabRefs = useRef(new Map<string, HTMLButtonElement>());
    const pendingFocusRef = useRef(false);
    const previousSettingsOpenRef = useRef(settingsOpen);

    const openBrowserPicker = useCallback(() => {
        fileInputRef.current?.click();
    }, []);

    const handleOpenPdf = useCallback(() => {
        if (!canOpenNativePdf()) {
            openBrowserPicker();
            return;
        }

        try {
            Promise.resolve(onOpenPdf()).then(
                (opened) => {
                    if (opened === false) {
                        return;
                    }
                },
                () => {
                    openBrowserPicker();
                },
            );
        } catch {
            openBrowserPicker();
        }
    }, [canOpenNativePdf, onOpenPdf, openBrowserPicker]);

    const handleCloseSession = useCallback(
        (sessionId: string) => {
            pendingFocusRef.current = true;
            onCloseSession(sessionId);
        },
        [onCloseSession],
    );

    useEffect(() => {
        const settingsClosed = previousSettingsOpenRef.current && !settingsOpen;
        previousSettingsOpenRef.current = settingsOpen;
        const activeTab = activeBookId ? tabRefs.current.get(activeBookId) : settingsActive ? settingsButtonRef.current
            : activeSessionId ? tabRefs.current.get(activeSessionId) : null;
        if (!homeActive) activeTab?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});

        if (!pendingFocusRef.current && !settingsClosed) {
            return;
        }

        if (activeBookId) {
            activeTab?.focus();
        } else if (settingsActive) {
            settingsButtonRef.current?.focus();
        } else if (homeActive || sessions.length === 0) {
            homeButtonRef.current?.focus();
        } else {
            const focusTarget =
                (activeSessionId ? tabRefs.current.get(activeSessionId) : null) ??
                tabRefs.current.get(sessions[0].id);
            focusTarget?.focus();
        }
        pendingFocusRef.current = false;
    }, [activeBookId, activeSessionId, books.length, homeActive, sessions, settingsActive, settingsOpen]);

    return (
        <header className="reader-tabs" aria-label="文档导航栏">
            <button
                ref={homeButtonRef}
                type="button"
                className={homeActive ? 'reader-home-button active' : 'reader-home-button'}
                aria-current={homeActive ? 'page' : undefined}
                onClick={onOpenHome}
            >
                <House size={15} aria-hidden="true"/>
                <span>首页</span>
            </button>

            <div className="reader-tab-list" role="tablist" aria-label="已打开文档">
                {sessions.map((session) => {
                    const active = !homeActive && !settingsActive && !activeBookId && session.id === activeSessionId;
                    const pageHint = session.totalPages
                        ? `${session.page}/${session.totalPages}`
                        : `p.${session.page}`;

                    return (
                        <div key={session.id} className="reader-tab-shell">
                            <button
                                ref={(element) => {
                                    if (element) {
                                        tabRefs.current.set(session.id, element);
                                    } else {
                                        tabRefs.current.delete(session.id);
                                    }
                                }}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                className={active ? 'tab active' : 'tab'}
                                title={`${session.title} · ${pageHint}`}
                                onClick={() => onSelectSession(session.id)}
                            >
                                <FileText size={14} aria-hidden="true"/>
                                <span className="tab-title">{session.title}</span>
                                <span className="tab-page-hint" aria-hidden="true">
                  {pageHint}
                </span>
                            </button>
                            <button
                                type="button"
                                className="reader-tab-close"
                                aria-label={`关闭文档 ${session.title}`}
                                title={`关闭文档 ${session.title}`}
                                onClick={() => handleCloseSession(session.id)}
                            >
                                <X size={14} aria-hidden="true"/>
                            </button>
                        </div>
                    );
                })}
                {books.map(book => (
                    <div key={book.id} className="reader-tab-shell">
                        <button type="button" role="tab" aria-selected={book.id === activeBookId}
                                ref={element => {
                                    if (element) tabRefs.current.set(book.id, element);
                                    else tabRefs.current.delete(book.id);
                                }}
                                title={book.id} className={book.id === activeBookId ? 'tab active' : 'tab'}
                                onClick={book.select}>
                            <BookOpenText size={14} aria-hidden="true"/>
                            <span className="tab-title">{book.title}</span>
                        </button>
                        <button type="button" className="reader-tab-close" title="关闭书稿"
                                aria-label={`关闭书稿 ${book.title}`} onClick={() => {
                                    pendingFocusRef.current = true;
                                    book.close();
                                }}>
                            <X size={14} aria-hidden="true"/>
                        </button>
                    </div>
                ))}
                {settingsOpen ? (
                    <div className="reader-tab-shell">
                        <button
                            ref={settingsButtonRef}
                            type="button"
                            role="tab"
                            aria-selected={settingsActive}
                            className={settingsActive ? 'tab active' : 'tab'}
                            onClick={onOpenSettings}
                        >
                            <Settings size={14} aria-hidden="true"/>
                            <span className="tab-title">设置</span>
                        </button>
                        <button
                            type="button"
                            className="reader-tab-close"
                            aria-label="关闭设置标签页"
                            title="关闭设置标签页"
                            onClick={() => {
                                pendingFocusRef.current = true;
                                onCloseSettings?.();
                            }}
                        >
                            <X size={14} aria-hidden="true"/>
                        </button>
                    </div>
                ) : null}
            </div>

            {!homeActive && <div className="reader-tabs-actions">
                <button
                    type="button"
                    className="reader-new-file-button"
                    aria-label={activeBookId ? '打开 PDF 文件' : '打开新文件'}
                    onClick={handleOpenPdf}
                >
                    <FilePlus2 size={15} aria-hidden="true"/>
                    <span>{activeBookId ? '打开 PDF' : '打开'}</span>
                </button>
                <input
                    ref={fileInputRef}
                    aria-label="从文档导航栏选择 PDF 文件"
                    className="reader-tabs-file-input"
                    type="file"
                    accept="application/pdf,.pdf"
                    tabIndex={-1}
                    onChange={onBrowserFileChange}
                />
            </div>}
        </header>
    );
}
