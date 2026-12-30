import {
    Bookmark,
    BookMarked,
    BookOpenText,
    FileClock,
    FolderOpen,
    Highlighter,
    Home,
    Library,
    type LucideIcon,
    NotebookPen,
    Sparkles,
    Star,
    Tags,
} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {AccountCenter} from '../account/AccountCenter';

type HomeSidebarPage =
    | 'home'
    | 'recentFiles'
    | 'favoriteFiles'
    | 'sessionRestore'
    | 'myDocuments'
    | 'folders'
    | 'tags'
    | 'notes'
    | 'manuscripts'
    | 'annotations'
    | 'bookmarks'
    | 'ai';

type HomeSidebarCounts = {
    recentFiles: number;
    favoriteFiles: number;
    restorableSessions: number;
};

type HomeSidebarProps = {
    activePage: HomeSidebarPage;
    counts: HomeSidebarCounts;
    onOpenHome(): void;
    onOpenRecentFiles(): void;
    onOpenFavoriteFiles(): void;
    onOpenSessionRestore(): void;
    onOpenMyDocuments(): void;
    onOpenFolders(): void;
    onOpenTags(): void;
    onOpenNotes(): void;
    onOpenManuscripts?(): void;
    onOpenAnnotations(): void;
    onOpenBookmarks(): void;
    onOpenAi?(): void;
};

type SidebarItem = {
    page: HomeSidebarPage;
    label: string;
    Icon: LucideIcon;
    count?: number;
    onClick: () => void;
};

function SidebarNavItem({activePage, item}: { activePage: HomeSidebarPage; item: SidebarItem }) {
    const active = item.page === activePage;

    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (activePage === item.page) ref.current?.scrollIntoView?.({block: 'nearest'});
    }, [activePage, item.page]);
    return (
        <button
            ref={ref}
            title={item.label}
            type="button"
            className={active ? 'active' : undefined}
            aria-current={active ? 'page' : undefined}
            aria-label={typeof item.count === 'number' ? `${item.label} ${item.count}` : item.label}
            onClick={item.onClick}
        >
            <item.Icon size={16}/>
            <span className="home-nav-label">{item.label}</span>
            {typeof item.count === 'number' ? (
                <span className="home-nav-count" aria-hidden="true">
          {item.count}
        </span>
            ) : null}
        </button>
    );
}

function SidebarGroup({
                          activePage,
                          label,
                          items,
                      }: {
    activePage: HomeSidebarPage;
    label: string;
    items: SidebarItem[];
}) {
    return (
        <div className="home-nav-group">
            <span className="home-nav-heading">{label}</span>
            <div className="home-nav-list">
                {items.map((item) => (
                    <SidebarNavItem key={item.page} activePage={activePage} item={item}/>
                ))}
            </div>
        </div>
    );
}

export function HomeSidebar({
                                activePage,
                                counts,
                                onOpenHome,
                                onOpenRecentFiles,
                                onOpenFavoriteFiles,
                                onOpenSessionRestore,
                                onOpenMyDocuments,
                                onOpenFolders,
                                onOpenTags,
                                onOpenNotes,
                                onOpenManuscripts,
                                onOpenAnnotations,
                                onOpenBookmarks,
                                onOpenAi,
                            }: HomeSidebarProps) {
    const navigationItems: SidebarItem[] = [
        {
            page: 'home',
            label: '首页',
            Icon: Home,
            onClick: onOpenHome,
        },
        {
            page: 'recentFiles',
            label: '最近文件',
            Icon: FileClock,
            count: counts.recentFiles,
            onClick: onOpenRecentFiles,
        },
        {
            page: 'favoriteFiles',
            label: '收藏文件',
            Icon: Star,
            count: counts.favoriteFiles,
            onClick: onOpenFavoriteFiles,
        },
        {
            page: 'sessionRestore',
            label: '会话恢复',
            Icon: BookMarked,
            count: counts.restorableSessions,
            onClick: onOpenSessionRestore,
        },
    ];

    const libraryItems: SidebarItem[] = [
        {
            page: 'myDocuments',
            label: '我的文献',
            Icon: Library,
            onClick: onOpenMyDocuments,
        },
        {
            page: 'folders',
            label: '文件夹',
            Icon: FolderOpen,
            onClick: onOpenFolders,
        },
        {
            page: 'tags',
            label: '标签管理',
            Icon: Tags,
            onClick: onOpenTags,
        },
        {
            page: 'notes',
            label: '笔记管理',
            Icon: NotebookPen,
            onClick: onOpenNotes,
        },
        ...(onOpenManuscripts ? [{
            page: 'manuscripts' as const,
            label: '我的书稿',
            Icon: BookOpenText,
            onClick: onOpenManuscripts,
        }] : []),
    ];

    const toolItems: SidebarItem[] = [
        ...(onOpenAi ? [{page: 'ai' as const, label: 'AI 科研助手', Icon: Sparkles, onClick: onOpenAi}] : []),
        {
            page: 'annotations',
            label: '批注管理',
            Icon: Highlighter,
            onClick: onOpenAnnotations,
        },
        {
            page: 'bookmarks',
            label: '书签管理',
            Icon: Bookmark,
            onClick: onOpenBookmarks,
        },
    ];

    return (
        <aside className="home-sidebar">
            <nav aria-label="主导航" className="home-nav">
                <SidebarGroup activePage={activePage} label="导航" items={navigationItems}/>
                <SidebarGroup activePage={activePage} label="知识库" items={libraryItems}/>
                <SidebarGroup activePage={activePage} label="工具" items={toolItems}/>
            </nav>
            <div className="home-sidebar-actions">
                <AccountCenter activePage={activePage}/>
            </div>
        </aside>
    );
}

export type {HomeSidebarPage, HomeSidebarProps};
