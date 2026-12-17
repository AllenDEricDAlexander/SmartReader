import {
    ArrowLeft,
    BarChart3,
    Database,
    FileCog,
    Info,
    Keyboard,
    type LucideIcon,
    MessageSquareText,
    Palette,
    RotateCcw,
    Save,
    Search,
    Server,
    X,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {version} from '../../package.json';
import type {CommandId, CommandRegistry} from '../commands/commandRegistry';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {CacheSettings} from './CacheSettings';
import {DesktopIntegrationSettings} from './DesktopIntegrationSettings';
import {SessionRestoreSettings} from './SessionRestoreSettings';
import {ShortcutSettings} from './ShortcutSettings';
import {AiSettings} from './AiSettings';
import {AiPromptSettings} from './AiPromptSettings';
import {AiUsageSettings} from './AiUsageSettings';
import {AppearanceSettings} from './AppearanceSettings';
import {AboutSettings} from './AboutSettings';
import type {HomeAppVersion} from '../home/homeTypes';
import type {CacheStats} from '../persistence/persistenceApi';
import {useResearch} from '../app/ResearchContext';
import './settingsWorkspace.css';

export type SettingsSection =
    | 'appearance'
    | 'shortcuts'
    | 'cache'
    | 'desktop'
    | 'restore'
    | 'ai'
    | 'ai-prompts'
    | 'ai-usage'
    | 'about';

type SettingsWorkspaceProps = {
    commandRegistry: CommandRegistry;
    preferences: ReaderPreferences;
    openSessionCount: number;
    recentDocumentCount: number;
    appVersion?: HomeAppVersion;
    cacheStats?: CacheStats;
    initialSection?: SettingsSection;
    navigationRequest?: number;
    active?: boolean;
    saving?: boolean;
    onClose(): void;
    onSave(preferences: ReaderPreferences): void | Promise<void>;
};

type SectionDefinition = {
    id: SettingsSection;
    label: string;
    description: string;
    keywords: string;
    Icon: LucideIcon;
};
const navigationGroups: Array<{
    label: string;
    keywords: string;
    researchOnly?: boolean;
    sections: SectionDefinition[];
}> = [
    {
        label: '通用',
        keywords: 'general preferences',
        sections: [
            {
                id: 'appearance',
                label: '外观',
                description: '调整界面主题与首页，打造舒适的阅读环境。',
                keywords:
                    'appearance theme light dark eye care 主题 亮色 暗色 护眼 首页 欢迎语',
                Icon: Palette,
            },
            {
                id: 'restore',
                label: '会话恢复',
                description: '重新打开应用时，继续上次的阅读进度。',
                keywords: 'session restore startup 启动 恢复 文档 标签',
                Icon: RotateCcw,
            },
            {
                id: 'shortcuts',
                label: '快捷键',
                description: '用熟悉的键盘操作，更快完成日常阅读。',
                keywords: 'shortcuts keyboard keybindings 键盘 按键',
                Icon: Keyboard,
            },
        ],
    },
    {
        label: 'AI 与智能',
        keywords: 'ai intelligence',
        researchOnly: true,
        sections: [
            {
                id: 'ai',
                label: 'AI 厂商',
                description: '管理模型服务、访问密钥与知识库检索。',
                keywords:
                    'providers models api key embedding milvus 厂商 密钥 模型 向量 自动化',
                Icon: Server,
            },
            {
                id: 'ai-prompts',
                label: 'AI 提示词',
                description: '为不同场景定制 AI 的回答方式。',
                keywords: 'prompts agent system 文献问答 模型直答 阅读抽屉',
                Icon: MessageSquareText,
            },
            {
                id: 'ai-usage',
                label: 'AI 用量',
                description: '查看各场景 Token 消耗趋势、模型分布与调用明细',
                keywords: 'usage observability token latency traces 用量 可观测 调用 耗时 消耗',
                Icon: BarChart3,
            },
        ],
    },
    {
        label: '系统',
        keywords: 'system',
        sections: [
            {
                id: 'cache',
                label: '缓存',
                description: '查看本地存储用量与阅读缓存状态。',
                keywords: 'cache storage disk path directory migration 缓存 存储 磁盘 数据库 路径 文件夹 迁移 位置',
                Icon: Database,
            },
            {
                id: 'desktop',
                label: '桌面集成',
                description: '了解系统文件打开方式与 PDF 文件关联。',
                keywords: 'desktop integration open with pdf 桌面 集成 关联 默认应用',
                Icon: FileCog,
            },
            {
                id: 'about',
                label: '版本信息',
                description: '关于 SmartReader，以及应用更新信息。',
                keywords: 'about version update 版本 更新 关于',
                Icon: Info,
            },
        ],
    },
];
const preferenceSections: SettingsSection[] = [
    'appearance',
    'shortcuts',
    'restore',
];

type PreferenceField = Exclude<keyof ReaderPreferences, 'shortcuts'>;

function preferenceFields(preferences: ReaderPreferences): PreferenceField[] {
    return (Object.keys(preferences) as Array<keyof ReaderPreferences>).filter(
        (key): key is PreferenceField => key !== 'shortcuts',
    );
}

function rebaseDraft(
    draft: ReaderPreferences,
    preferences: ReaderPreferences,
    edits: Map<string, number>,
): ReaderPreferences {
    const preserved = Object.fromEntries(
        preferenceFields(draft)
            .filter((key) => edits.has(key))
            .map((key) => [key, draft[key]]),
    );
    const shortcuts = {...preferences.shortcuts};
    for (const key of Object.keys(draft.shortcuts) as CommandId[]) {
        if (edits.has(`shortcut:${key}`)) shortcuts[key] = draft.shortcuts[key];
    }
    return {...preferences, ...preserved, shortcuts};
}

export function SettingsWorkspace({
                                      commandRegistry,
                                      preferences,
                                      openSessionCount,
                                      recentDocumentCount,
                                      appVersion = {version, build: null},
                                      cacheStats,
                                      initialSection = 'shortcuts',
                                      navigationRequest = 0,
                                      active = true,
                                      saving,
                                      onClose,
                                      onSave,
                                  }: SettingsWorkspaceProps) {
    const research = useResearch();
    const [activeSection, setActiveSection] =
        useState<SettingsSection>(initialSection);
    const [draftPreferences, setDraftPreferences] = useState(preferences);
    const [dirty, setDirty] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [localSaving, setLocalSaving] = useState(false);
    const [search, setSearch] = useState('');
    const workspaceRef = useRef<HTMLElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const draftRef = useRef(preferences);
    const editVersions = useRef(new Map<string, number>());
    const editVersion = useRef(0);
    const savingRef = useRef(false);
    const isPreferenceSection = preferenceSections.includes(activeSection);
    const isSaving = Boolean(saving || localSaving);
    const activeDefinition = navigationGroups
        .flatMap((group) => group.sections)
        .find((section) => section.id === activeSection)!;
    const query = search.trim().toLocaleLowerCase();
    const groups = navigationGroups
        .filter((group) => !group.researchOnly || research)
        .map((group) => ({
            ...group,
            sections: group.sections.filter((section) =>
                `${group.label} ${group.keywords} ${section.label} ${section.id} ${section.keywords}`
                    .toLocaleLowerCase()
                    .includes(query),
            ),
        }))
        .filter((group) => group.sections.length > 0);

    useEffect(() => {
        setActiveSection(
            (initialSection === 'ai' || initialSection === 'ai-prompts' || initialSection === 'ai-usage') && !research
                ? 'appearance'
                : initialSection,
        );
        setSearch('');
    }, [initialSection, navigationRequest, research]);

    useEffect(() => {
        if (contentRef.current) contentRef.current.scrollTop = 0;
    }, [activeSection]);

    useEffect(() => {
        const next = rebaseDraft(
            draftRef.current,
            preferences,
            editVersions.current,
        );
        draftRef.current = next;
        setDraftPreferences(next);
    }, [dirty, preferences]);

    const updateDraftPreferences = (nextPreferences: ReaderPreferences) => {
        const previous = draftRef.current;
        const version = ++editVersion.current;
        for (const key of preferenceFields(nextPreferences)) {
            if (nextPreferences[key] !== previous[key]) {
                if (
                    !savingRef.current &&
                    !saving &&
                    nextPreferences[key] === preferences[key]
                )
                    editVersions.current.delete(key);
                else editVersions.current.set(key, version);
            }
        }
        for (const key of Object.keys(nextPreferences.shortcuts) as CommandId[]) {
            if (nextPreferences.shortcuts[key] !== previous.shortcuts[key]) {
                if (
                    !savingRef.current &&
                    !saving &&
                    nextPreferences.shortcuts[key] === preferences.shortcuts[key]
                )
                    editVersions.current.delete(`shortcut:${key}`);
                else editVersions.current.set(`shortcut:${key}`, version);
            }
        }
        setSaveError(null);
        setDirty(editVersions.current.size > 0);
        draftRef.current = nextPreferences;
        setDraftPreferences(nextPreferences);
    };

    const handleSave = async () => {
        if (savingRef.current || saving || !dirty) return;
        savingRef.current = true;
        setLocalSaving(true);
        const submitted = draftRef.current;
        const submittedVersions = new Map(editVersions.current);
        setSaveError(null);
        try {
            await onSave(submitted);
            for (const [key, version] of submittedVersions) {
                if (editVersions.current.get(key) === version)
                    editVersions.current.delete(key);
            }
            setDirty(editVersions.current.size > 0);
        } catch (error) {
            setSaveError(
                error instanceof Error
                    ? `设置保存失败：${error.message}`
                    : '设置保存失败，请重试。',
            );
        } finally {
            savingRef.current = false;
            setLocalSaving(false);
        }
    };

    const handleClose = () => {
        editVersions.current.clear();
        setDirty(false);
        onClose();
    };

    const handleDefaults = () => {
        const current = draftRef.current;
        const defaults = defaultReaderPreferences;
        if (activeSection === 'appearance')
            updateDraftPreferences({
                ...current,
                theme: defaults.theme,
                homeWelcomeEnabled: defaults.homeWelcomeEnabled,
                homeQuickTipsEnabled: defaults.homeQuickTipsEnabled,
                homeDesktopIntegrationEnabled: defaults.homeDesktopIntegrationEnabled,
            });
        if (activeSection === 'restore')
            updateDraftPreferences({
                ...current,
                sessionRestoreEnabled: defaults.sessionRestoreEnabled,
                restoreScope: defaults.restoreScope,
            });
        if (activeSection === 'shortcuts')
            updateDraftPreferences({
                ...current,
                shortcuts: {...defaults.shortcuts},
            });
    };

    const handleSettingsKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return false;
        const target = event.target instanceof Element ? event.target : null;
        if (
            isPreferenceSection &&
            (event.metaKey || event.ctrlKey) &&
            !event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() === 's'
        ) {
            event.preventDefault();
            void handleSave();
            return true;
        }
        const editing = target?.closest(
            'input, textarea, select, [contenteditable="true"], [role="textbox"]',
        );
        if (
            event.key === '/' &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.shiftKey &&
            !editing
        ) {
            event.preventDefault();
            searchRef.current?.focus();
            return true;
        }
        return false;
    };

    // Handle keys outside this tab before reader commands, while letting focused controls (including recorders) handle their own keys first.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const workspace = workspaceRef.current;
            if (
                !workspace ||
                workspace.closest('[hidden]') ||
                (event.target instanceof Node && workspace.contains(event.target))
            )
                return;
            if (handleSettingsKey(event)) event.stopImmediatePropagation();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    });

    return (
        <section
            ref={workspaceRef}
            className="settings-workspace"
            aria-label="设置工作区"
            onKeyDown={(event) => {
                if (handleSettingsKey(event.nativeEvent)) event.stopPropagation();
                if (
                    event.target instanceof Element &&
                    event.target.closest(
                        'input, textarea, select, [contenteditable="true"]',
                    )
                )
                    event.stopPropagation();
            }}
        >
            <aside className="settings-sidebar">
                <div className="settings-sidebar-heading">
                    <button
                        type="button"
                        className="settings-icon-button"
                        aria-label="返回阅读工作台"
                        onClick={handleClose}
                    >
                        <ArrowLeft size={17}/>
                    </button>
                    <strong>设置</strong>
                </div>
                <div className="settings-search">
                    <Search size={15} aria-hidden="true"/>
                    <input
                        ref={searchRef}
                        aria-label="搜索设置"
                        placeholder="搜索设置…"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                                setSearch('');
                                event.currentTarget.blur();
                            }
                        }}
                    />
                    {search ? (
                        <button
                            type="button"
                            className="settings-icon-button"
                            aria-label="清除设置搜索"
                            onClick={() => {
                                setSearch('');
                                searchRef.current?.focus();
                            }}
                        >
                            <X size={13}/>
                        </button>
                    ) : (
                        <kbd>/</kbd>
                    )}
                </div>
                <nav className="settings-nav" aria-label="设置导航">
                    {groups.map((group) => (
                        <div
                            key={group.label}
                            className="settings-nav-group"
                            role="group"
                            aria-label={group.label}
                        >
                            <p className="settings-nav-heading">{group.label}</p>
                            {group.sections.map(({id, label, Icon}) => (
                                <button
                                    key={id}
                                    type="button"
                                    className={id === activeSection ? 'active' : undefined}
                                    aria-current={id === activeSection ? 'page' : undefined}
                                    onClick={() => setActiveSection(id)}
                                >
                                    <Icon size={17} aria-hidden="true"/>
                                    <span>{label}</span>
                                </button>
                            ))}
                        </div>
                    ))}
                    {groups.length === 0 ? (
                        <p className="settings-search-empty" role="status">
                            未找到匹配的设置，试试其他关键词。
                        </p>
                    ) : null}
                </nav>
                <button
                    type="button"
                    className="settings-version"
                    onClick={() => {
                        setActiveSection('about');
                        setSearch('');
                    }}
                >
                    SmartReader <span>v{appVersion.version}</span>
                </button>
            </aside>
            <div className="settings-main">
                <header className="settings-header">
                    <div>
                        <h1>{activeDefinition.label}</h1>
                        <p>{activeDefinition.description}</p>
                    </div>
                    <div className="settings-header-actions">
                        {isPreferenceSection ? (
                            <button
                                type="button"
                                className="settings-reset"
                                disabled={isSaving}
                                onClick={handleDefaults}
                            >
                                <RotateCcw size={14}/>
                                恢复默认
                            </button>
                        ) : null}
                        <button
                            type="button"
                            className="settings-icon-button"
                            aria-label="关闭设置"
                            onClick={handleClose}
                        >
                            <X size={18}/>
                        </button>
                    </div>
                </header>
                <div ref={contentRef} className="settings-content">
                    <div className="settings-content-column">
                        {activeSection === 'about' ? (
                            <AboutSettings appVersion={appVersion}/>
                        ) : null}
                        {activeSection === 'appearance' ? (
                            <AppearanceSettings
                                preferences={draftPreferences}
                                onChange={updateDraftPreferences}
                            />
                        ) : null}
                        {activeSection === 'ai' && research ? (
                            <AiSettings library={research.library} ai={research.ai}/>
                        ) : null}
                        {activeSection === 'ai-prompts' && research ? (
                            <AiPromptSettings library={research.library} ai={research.ai}/>
                        ) : null}
                        {activeSection === 'ai-usage' && research ? (
                            <AiUsageSettings active={active}/>
                        ) : null}
                        {activeSection === 'shortcuts' ? (
                            <ShortcutSettings
                                commandRegistry={commandRegistry}
                                preferences={draftPreferences}
                                onChange={updateDraftPreferences}
                            />
                        ) : null}
                        {activeSection === 'cache' ? (
                            <CacheSettings
                                openSessionCount={openSessionCount}
                                recentDocumentCount={recentDocumentCount}
                                cacheStats={cacheStats}
                            />
                        ) : null}
                        {activeSection === 'desktop' ? (
                            <DesktopIntegrationSettings/>
                        ) : null}
                        {activeSection === 'restore' ? (
                            <SessionRestoreSettings
                                preferences={draftPreferences}
                                onChange={updateDraftPreferences}
                            />
                        ) : null}
                    </div>
                </div>
                {isPreferenceSection && (dirty || isSaving || saveError) ? (
                    <div
                        className="settings-dirty-bar"
                        aria-label="未保存的设置"
                        aria-busy={isSaving}
                    >
                        <div className="settings-dirty-copy">
                            {saveError ? (
                                <p className="settings-error" role="alert">
                                    {saveError}
                                </p>
                            ) : (
                                <p role="status">
                                    {isSaving ? '正在保存设置…' : '你有未保存的更改'}
                                </p>
                            )}
                            <small>
                                保存后应用于阅读工作台 <kbd>⌘ / Ctrl + S</kbd>
                            </small>
                        </div>
                        <div className="settings-dirty-actions">
                            <button type="button" disabled={isSaving} onClick={handleClose}>
                                取消
                            </button>
                            <button
                                type="button"
                                className="primary-action"
                                disabled={isSaving || !dirty}
                                onClick={() => void handleSave()}
                            >
                                <Save size={14}/>
                                保存设置
                            </button>
                        </div>
                    </div>
                ) : null}
            </div>
        </section>
    );
}
