import {FileInput, FolderOpen, Search, Settings} from 'lucide-react';
import {type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useRef} from 'react';
import {defaultShortcutAliases, defaultShortcuts} from '../commands/commandRegistry';
import {AppLogo} from '../components/AppLogo';

type HomeTopBarProps = {
    themeSwitcher?: ReactNode;
    searchShortcut?: string | null;
    onOpenPdf(): void;
    onOpenGlobalSearch(): void;
    onOpenImport(): void;
    onOpenSettings(): void;
};

const focusRestoreMarker = 'globalSearchRestoreFocus';

function shortcutWithNamedSpace(shortcut: string) {
    return shortcut.endsWith(' ') ? `${shortcut.slice(0, -1)}Space` : shortcut;
}

export function HomeTopBar({
                               themeSwitcher,
                               searchShortcut = defaultShortcuts.globalSearch,
                               onOpenPdf,
                               onOpenGlobalSearch,
                               onOpenImport,
                               onOpenSettings,
                           }: HomeTopBarProps) {
    const mouseDownOnSearchRef = useRef(false);
    const ignoreNextSearchClickRef = useRef(false);
    const suppressNextSearchFocusRef = useRef(false);
    const searchBindings = searchShortcut
        ? [searchShortcut, ...defaultShortcutAliases('global.search.open', searchShortcut)].map(shortcutWithNamedSpace).join(' ')
        : undefined;
    const shortcutHint = searchShortcut ? shortcutWithNamedSpace(searchShortcut)
        .replaceAll('Meta+', '⌘').replaceAll('Control+', 'Ctrl+')
        .replaceAll('Shift+', '⇧').replaceAll('Alt+', '⌥') : null;

    const handleSearchFocus = (event: FocusEvent<HTMLInputElement>) => {
        if (event.currentTarget.dataset[focusRestoreMarker] === 'true') {
            delete event.currentTarget.dataset[focusRestoreMarker];
            suppressNextSearchFocusRef.current = false;
            return;
        }

        if (suppressNextSearchFocusRef.current) {
            suppressNextSearchFocusRef.current = false;
            return;
        }

        if (mouseDownOnSearchRef.current) {
            ignoreNextSearchClickRef.current = true;
            window.setTimeout(() => {
                mouseDownOnSearchRef.current = false;
                ignoreNextSearchClickRef.current = false;
            }, 0);
        }

        onOpenGlobalSearch();
        suppressNextSearchFocusRef.current = true;
    };

    const handleSearchClick = (event: MouseEvent<HTMLInputElement>) => {
        mouseDownOnSearchRef.current = false;

        if (ignoreNextSearchClickRef.current) {
            ignoreNextSearchClickRef.current = false;
            return;
        }

        if (document.activeElement === event.currentTarget) {
            suppressNextSearchFocusRef.current = true;
        }
        onOpenGlobalSearch();
    };

    const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            suppressNextSearchFocusRef.current = true;
            onOpenGlobalSearch();
        }
    };

    return (
        <header className="home-top-bar" aria-label="SmartReader 顶部栏">
            <div className="home-top-brand">
                <AppLogo size={36}/>
                <div className="home-top-title">
                    <strong>SmartReader</strong>
                    <span>本地优先的 PDF 阅读器</span>
                </div>
                <button
                    type="button"
                    className="top-open-button"
                    aria-label="打开文件"
                    title="打开文件"
                    onClick={onOpenPdf}
                >
                    <FolderOpen size={18} aria-hidden="true"/>
                    <span>打开文件</span>
                </button>
            </div>

            <label className="global-search-trigger">
                <Search size={18} aria-hidden="true"/>
                <input
                    aria-label="全局搜索"
                    aria-keyshortcuts={searchBindings}
                    placeholder="搜索文件、书签、批注..."
                    readOnly
                    type="search"
                    onClick={handleSearchClick}
                    onFocus={handleSearchFocus}
                    onKeyDown={handleSearchKeyDown}
                    onMouseDown={() => {
                        mouseDownOnSearchRef.current = true;
                    }}
                />
                {shortcutHint ? <kbd title={searchShortcut ?? undefined}>{shortcutHint}</kbd> : null}
            </label>

            {themeSwitcher}
            <nav className="top-shortcuts" aria-label="全局快捷入口">
                <button type="button" aria-label="导入文献" title="导入文献" onClick={onOpenImport}>
                    <FileInput size={18} aria-hidden="true"/>
                    <span>导入文献</span>
                </button>
                <button type="button" aria-label="设置" title="设置" onClick={onOpenSettings}>
                    <Settings size={18} aria-hidden="true"/>
                </button>
            </nav>
        </header>
    );
}
