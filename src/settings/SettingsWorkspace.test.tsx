import {act, fireEvent, screen, waitFor, within,} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {version as packageVersion} from '../../package.json';
import {ResearchContext, type ResearchServices} from '../app/ResearchContext';
import {CommandRegistry} from '../commands/commandRegistry';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {renderApp} from '../test/renderApp';
import {type SettingsSection, SettingsWorkspace} from './SettingsWorkspace';

function renderSettingsWorkspace(initialSection?: SettingsSection) {
    const props = {
        commandRegistry: new CommandRegistry(),
        preferences: defaultReaderPreferences,
        openSessionCount: 2,
        recentDocumentCount: 3,
        cacheStats: {
            usedBytes: 1.24 * 1024 ** 3,
            totalBytes: 5 * 1024 ** 3,
            fileCount: 42,
        },
        onClose: vi.fn(),
        onSave: vi.fn(),
        ...(initialSection ? {initialSection} : {}),
    };

    return {...renderApp(<SettingsWorkspace {...props} />), props};
}

describe('SettingsWorkspace', () => {
    it('opens AI usage after AI prompts and hides preference actions there', async () => {
        const props = {
            commandRegistry: new CommandRegistry(),
            preferences: defaultReaderPreferences,
            initialSection: 'appearance' as const,
            openSessionCount: 0,
            recentDocumentCount: 0,
            onSave: vi.fn(),
            onClose: vi.fn(),
        };
        // The usage panel reads the ledger without initializing the library.
        const research = {} as ResearchServices;
        renderApp(<ResearchContext.Provider
            value={research}><SettingsWorkspace {...props} /></ResearchContext.Provider>);
        fireEvent.click(screen.getByRole('checkbox', {name: /首页显示快速上手/}));

        const group = within(screen.getByRole('group', {name: 'AI 与智能'}));
        expect(group.getAllByRole('button').map((button) => button.textContent)).toEqual(['AI 厂商', 'AI 提示词', 'AI 用量']);
        fireEvent.click(group.getByRole('button', {name: 'AI 用量'}));
        expect(screen.getByRole('heading', {name: 'AI 用量'})).toBeInTheDocument();
        expect(group.getByRole('button', {name: 'AI 用量'})).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('button', {name: '保存设置'})).not.toBeInTheDocument();
        expect(await screen.findByText('所选范围内暂无调用记录')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '外观'}));
        expect(screen.getByLabelText('未保存的设置')).toBeInTheDocument();
    });

    it('associates switch descriptions and lets the setting title toggle its control', () => {
        renderSettingsWorkspace('appearance');
        const toggle = screen.getByRole('checkbox', {
            name: '进入首页时显示欢迎语',
        });
        expect(toggle).toHaveAccessibleDescription(
            '在首页顶部显示欢迎信息。',
        );
        fireEvent.click(screen.getByText('进入首页时显示欢迎语'));
        expect(toggle).not.toBeChecked();
    });

    it('reserves save and search keys before reader commands when focus is outside settings', () => {
        const readerCommand = vi.fn();
        window.addEventListener('keydown', readerCommand);
        try {
            const {props} = renderSettingsWorkspace('appearance');
            fireEvent.click(
                screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
            );
            fireEvent.keyDown(window, {key: 's', metaKey: true, shiftKey: true});
            expect(props.onSave).not.toHaveBeenCalled();
            readerCommand.mockClear();
            fireEvent.keyDown(window, {key: 's', metaKey: true});
            expect(props.onSave).toHaveBeenCalledOnce();
            expect(readerCommand).not.toHaveBeenCalled();
            fireEvent.keyDown(window, {key: '/'});
            expect(screen.getByRole('textbox', {name: '搜索设置'})).toHaveFocus();
            expect(readerCommand).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('keydown', readerCommand);
        }
    });

    it('ignores global save and search while a dirty settings tab is hidden', () => {
        const props = {
            commandRegistry: new CommandRegistry(),
            preferences: defaultReaderPreferences,
            initialSection: 'appearance' as const,
            openSessionCount: 0,
            recentDocumentCount: 0,
            onSave: vi.fn(),
            onClose: vi.fn(),
        };
        const {rerender} = renderApp(
            <div>
                <SettingsWorkspace {...props} />
            </div>,
        );
        fireEvent.click(
            screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
        );
        rerender(
            <div hidden>
                <SettingsWorkspace {...props} />
            </div>,
        );
        fireEvent.keyDown(window, {key: 's', ctrlKey: true});
        fireEvent.keyDown(window, {key: '/'});
        expect(props.onSave).not.toHaveBeenCalled();
        expect(screen.getByLabelText('搜索设置')).not.toHaveFocus();
        rerender(
            <div>
                <SettingsWorkspace {...props} />
            </div>,
        );
        expect(
            screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
        ).not.toBeChecked();
    });

    it('retains explicit edits through a failed external preference save', () => {
        const {props, rerender} = renderSettingsWorkspace('appearance');
        rerender(
            <SettingsWorkspace
                {...props}
                saving
                preferences={{...defaultReaderPreferences, theme: 'dark'}}
            />,
        );
        fireEvent.click(screen.getByRole('button', {name: '护眼色'}));
        fireEvent.click(screen.getByRole('button', {name: '暗色'}));
        rerender(<SettingsWorkspace {...props} />);
        expect(screen.getByRole('button', {name: '暗色'})).toHaveAttribute(
            'aria-pressed',
            'true',
        );
        expect(screen.getByLabelText('未保存的设置')).toBeInTheDocument();
    });

    it('filters navigation by group names and Chinese or English keywords, with reset and empty states', () => {
        renderSettingsWorkspace('appearance');
        const search = screen.getByRole('textbox', {name: '搜索设置'});
        const nav = within(screen.getByRole('navigation', {name: '设置导航'}));
        fireEvent.change(search, {target: {value: '系统'}});
        expect(nav.getAllByRole('button')).toHaveLength(3);
        expect(nav.queryByRole('button', {name: '外观'})).not.toBeInTheDocument();
        fireEvent.change(search, {target: {value: 'KEYBOARD'}});
        expect(nav.getByRole('button', {name: '快捷键'})).toBeInTheDocument();
        expect(nav.getAllByRole('button')).toHaveLength(1);
        fireEvent.change(search, {target: {value: '护眼'}});
        expect(nav.getByRole('button', {name: '外观'})).toBeInTheDocument();
        fireEvent.change(search, {target: {value: 'no-such-setting'}});
        expect(nav.getByRole('status')).toHaveTextContent('未找到匹配的设置');
        fireEvent.click(screen.getByRole('button', {name: '清除设置搜索'}));
        expect(nav.getAllByRole('button')).toHaveLength(6);
        expect(
            nav.queryByRole('group', {name: 'AI 与智能'}),
        ).not.toBeInTheDocument();
    });

    it('focuses search with slash without intercepting typing or a hidden settings tab', () => {
        const {props, rerender} = renderSettingsWorkspace('appearance');
        const search = screen.getByRole('textbox', {name: '搜索设置'});
        fireEvent.keyDown(window, {key: '/'});
        expect(search).toHaveFocus();
        fireEvent.change(search, {target: {value: 'cache'}});
        fireEvent.keyDown(search, {key: 'Escape'});
        expect(search).toHaveValue('');
        expect(search).not.toHaveFocus();
        rerender(
            <div hidden>
                <SettingsWorkspace {...props} />
            </div>,
        );
        fireEvent.keyDown(window, {key: '/'});
        expect(screen.getByLabelText('搜索设置')).not.toHaveFocus();
    });

    it('shows the dirty bar only after changes and hides it when edits are reverted', () => {
        renderSettingsWorkspace('appearance');
        expect(screen.queryByLabelText('未保存的设置')).not.toBeInTheDocument();
        const welcome = screen.getByRole('checkbox', {
            name: '进入首页时显示欢迎语',
        });
        fireEvent.click(welcome);
        expect(screen.getByLabelText('未保存的设置')).toHaveTextContent(
            '你有未保存的更改',
        );
        fireEvent.click(welcome);
        expect(screen.queryByLabelText('未保存的设置')).not.toBeInTheDocument();
    });

    it.each(['cache', 'desktop'] as const)(
        'hides preference actions in the %s section while keeping the draft',
        (section) => {
            const {props, rerender} = renderSettingsWorkspace('appearance');
            fireEvent.click(
                screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
            );
            rerender(<SettingsWorkspace {...props} initialSection={section}/>);
            for (const name of ['恢复默认', '取消', '保存设置'])
                expect(screen.queryByRole('button', {name})).not.toBeInTheDocument();
            fireEvent.keyDown(window, {key: 's', metaKey: true});
            expect(props.onSave).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', {name: '外观'}));
            expect(screen.getByLabelText('未保存的设置')).toBeInTheDocument();
            expect(
                screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
            ).not.toBeChecked();
        },
    );

    it.each(['metaKey', 'ctrlKey'])(
        'saves with %s+S and does not overlap pending saves',
        async (modifier) => {
            let finish!: () => void;
            const pending = new Promise<void>((resolve) => {
                finish = resolve;
            });
            const {props, rerender} = renderSettingsWorkspace('appearance');
            props.onSave.mockReturnValue(pending);
            fireEvent.click(
                screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
            );
            fireEvent.keyDown(
                screen.getByRole('checkbox', {name: '进入首页时显示欢迎语'}),
                {key: 's', [modifier]: true},
            );
            fireEvent.keyDown(window, {key: 's', [modifier]: true});
            expect(props.onSave).toHaveBeenCalledOnce();
            expect(screen.getByLabelText('未保存的设置')).toHaveAttribute(
                'aria-busy',
                'true',
            );
            expect(screen.getByRole('button', {name: '保存设置'})).toBeDisabled();
            rerender(
                <SettingsWorkspace
                    {...props}
                    preferences={{
                        ...defaultReaderPreferences,
                        homeWelcomeEnabled: false,
                    }}
                />,
            );
            await act(async () => {
                finish();
                await pending;
            });
            expect(screen.queryByLabelText('未保存的设置')).not.toBeInTheDocument();
        },
    );

    it('disables restore scope while restoration is off and retains the previous scope', () => {
        renderSettingsWorkspace('restore');
        fireEvent.click(screen.getByRole('button', {name: '当前文档'}));
        fireEvent.click(
            screen.getByRole('checkbox', {name: '启动时恢复上次阅读状态'}),
        );
        expect(screen.getByRole('button', {name: '当前文档'})).toBeDisabled();
        expect(screen.getByRole('button', {name: '全部标签'})).toBeDisabled();
        expect(screen.getByText('开启会话恢复后可调整范围。')).toBeInTheDocument();
        fireEvent.click(
            screen.getByRole('checkbox', {name: '启动时恢复上次阅读状态'}),
        );
        expect(screen.getByRole('button', {name: '当前文档'})).toHaveAttribute(
            'aria-pressed',
            'true',
        );
    });

    it('restores only the active preference group and opens about from the version badge', async () => {
        const {props} = renderSettingsWorkspace('restore');
        fireEvent.click(screen.getByRole('button', {name: '当前文档'}));
        fireEvent.click(screen.getByRole('button', {name: '外观'}));
        fireEvent.click(screen.getByRole('button', {name: '暗色'}));
        fireEvent.click(screen.getByRole('button', {name: '恢复默认'}));
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(props.onSave).toHaveBeenCalledWith({
                ...defaultReaderPreferences,
                restoreScope: 'active',
            }),
        );
        fireEvent.click(
            screen.getByRole('button', {name: `SmartReader v${packageVersion}`}),
        );
        expect(
            screen.getByRole('heading', {level: 1, name: '版本信息'}),
        ).toBeInTheDocument();
    });

    it('restores the dismissed home cards through appearance settings', async () => {
        const onSave = vi.fn();
        renderApp(
            <SettingsWorkspace
                commandRegistry={new CommandRegistry()}
                preferences={{
                    ...defaultReaderPreferences,
                    homeQuickTipsEnabled: false,
                    homeDesktopIntegrationEnabled: false,
                }}
                openSessionCount={0}
                recentDocumentCount={0}
                initialSection="appearance"
                onClose={vi.fn()}
                onSave={onSave}
            />,
        );
        const quickTips = screen.getByRole('checkbox', {
            name: /首页显示快速上手/,
        });
        const desktopIntegration = screen.getByRole('checkbox', {
            name: /首页显示桌面集成/,
        });
        expect(quickTips).not.toBeChecked();
        expect(desktopIntegration).not.toBeChecked();
        fireEvent.click(quickTips);
        fireEvent.click(desktopIntegration);
        expect(onSave).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(onSave).toHaveBeenCalledWith(defaultReaderPreferences),
        );
    });

    it('shows the current version and an update check under about', () => {
        const {rerender, props} = renderSettingsWorkspace('about');
        rerender(
            <SettingsWorkspace
                {...props}
                appVersion={{version: '1.7', build: '86'}}
            />,
        );
        expect(
            screen.getByRole('heading', {name: '版本信息'}),
        ).toBeInTheDocument();
        expect(screen.getByText('版本 1.7 (Build 86)')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '检查更新'}));
        expect(screen.getByRole('status')).toHaveTextContent(
            '当前版本暂未接入自动检查更新。',
        );
        expect(props.onSave).not.toHaveBeenCalled();
    });

    it('saves the startup update switch explicitly and keeps manual checks available when disabled', async () => {
        const {props, rerender} = renderSettingsWorkspace('about');
        const updates = within(screen.getByRole('region', {name: '软件更新'}));
        const toggle = updates.getByRole('checkbox', {name: '启动时自动检查更新'});
        expect(toggle).toBeChecked();
        expect(toggle).toHaveAccessibleDescription('应用启动时从 GitHub 检查最新版本，发现新版仅提示，不自动下载。');
        fireEvent.click(updates.getByText('启动时自动检查更新'));
        expect(toggle).not.toBeChecked();
        expect(updates.getByRole('button', {name: '检查更新'})).toBeEnabled();
        expect(props.onSave).not.toHaveBeenCalled();

        const saved = {...defaultReaderPreferences, checkUpdatesOnStartup: false};
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() => expect(props.onSave).toHaveBeenCalledWith(saved));
        rerender(<SettingsWorkspace {...props} preferences={saved}/>);
        await waitFor(() => expect(screen.queryByLabelText('未保存的设置')).not.toBeInTheDocument());
        expect(toggle).not.toBeChecked();
        fireEvent.click(updates.getByRole('button', {name: '检查更新'}));
        expect(updates.getByRole('status')).toHaveTextContent('当前版本暂未接入自动检查更新。');
        expect(props.onSave).toHaveBeenCalledTimes(1);
    });

    it('discards a cancelled startup update draft', () => {
        const {props} = renderSettingsWorkspace('about');
        const toggle = screen.getByRole('checkbox', {name: '启动时自动检查更新'});
        fireEvent.click(toggle);
        expect(toggle).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '取消'}));
        expect(props.onClose).toHaveBeenCalledOnce();
        expect(props.onSave).not.toHaveBeenCalled();
        expect(toggle).toBeChecked();
    });

    it('restores the startup update default while preserving other saved preferences', async () => {
        const {props, rerender} = renderSettingsWorkspace('about');
        rerender(<SettingsWorkspace {...props} preferences={{
            ...defaultReaderPreferences, theme: 'dark', checkUpdatesOnStartup: false,
        }}/>);
        const toggle = screen.getByRole('checkbox', {name: '启动时自动检查更新'});
        expect(toggle).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '恢复默认'}));
        expect(toggle).toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({
            ...defaultReaderPreferences, theme: 'dark', checkUpdatesOnStartup: true,
        }));
    });

    it('retains a newer startup update edit during a pending save and merges external preferences', async () => {
        let complete!: () => void;
        const pending = new Promise<void>((resolve) => { complete = resolve; });
        const {props, rerender} = renderSettingsWorkspace('about');
        props.onSave.mockReturnValueOnce(pending);
        const toggle = screen.getByRole('checkbox', {name: '启动时自动检查更新'});
        fireEvent.click(toggle);
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        expect(props.onSave).toHaveBeenCalledWith({...defaultReaderPreferences, checkUpdatesOnStartup: false});
        expect(screen.getByRole('button', {name: '保存设置'})).toBeDisabled();
        fireEvent.click(toggle);
        const external = {...defaultReaderPreferences, checkUpdatesOnStartup: false, theme: 'dark' as const};
        rerender(<SettingsWorkspace {...props} preferences={external}/>);
        await act(async () => {
            complete();
            await pending;
        });
        expect(toggle).toBeChecked();
        expect(screen.getByLabelText('未保存的设置')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() => expect(props.onSave).toHaveBeenLastCalledWith({...external, checkUpdatesOnStartup: true}));
    });

    it('saves the home welcome preference only after saving settings', async () => {
        const {props} = renderSettingsWorkspace('appearance');
        const toggle = screen.getByRole('checkbox', {
            name: /进入首页时显示欢迎语/,
        });

        expect(toggle).toBeChecked();
        fireEvent.click(toggle);
        expect(toggle).not.toBeChecked();
        expect(props.onSave).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(props.onSave).toHaveBeenCalledWith({
                ...defaultReaderPreferences,
                homeWelcomeEnabled: false,
            }),
        );
    });

    it('discards a cancelled home welcome preference change', () => {
        const {props} = renderSettingsWorkspace('appearance');
        fireEvent.click(
            screen.getByRole('checkbox', {name: /进入首页时显示欢迎语/}),
        );
        fireEvent.click(screen.getByRole('button', {name: '取消'}));

        expect(props.onClose).toHaveBeenCalledOnce();
        expect(props.onSave).not.toHaveBeenCalled();
    });

    it.each([
        ['暗色', 'dark'],
        ['亮色', 'light'],
        ['护眼色', 'eye-care'],
    ])(
        'saves the selected %s theme with the other preferences',
        async (label, theme) => {
            const {props, rerender} = renderSettingsWorkspace('appearance');
            if (theme === 'light')
                rerender(
                    <SettingsWorkspace
                        {...props}
                        preferences={{...defaultReaderPreferences, theme: 'dark'}}
                    />,
                );
            const options = within(screen.getByRole('group', {name: '界面主题'}));

            fireEvent.click(options.getByRole('button', {name: label}));
            expect(options.getByRole('button', {name: label})).toHaveAttribute(
                'aria-pressed',
                'true',
            );
            expect(options.getAllByRole('button', {pressed: true})).toHaveLength(1);
            expect(props.onSave).not.toHaveBeenCalled();

            fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
            await waitFor(() => {
                expect(props.onSave).toHaveBeenCalledWith({
                    ...defaultReaderPreferences,
                    theme,
                });
            });
        },
    );

    it('shows shortcuts settings by default without an initial section', () => {
        renderSettingsWorkspace();

        expect(screen.getByRole('heading', {name: '快捷键'})).toBeInTheDocument();
        expect(
            screen.queryByRole('heading', {name: '缓存'}),
        ).not.toBeInTheDocument();
    });

    it('shows cache settings when the initial section is cache', () => {
        renderSettingsWorkspace('cache');

        expect(screen.getByRole('heading', {name: '缓存'})).toBeInTheDocument();
        expect(screen.getByText('1.24 GB / 5 GB')).toBeInTheDocument();
        expect(screen.getByText('已缓存 42 个文件')).toBeInTheDocument();
        expect(
            screen.queryByRole('heading', {name: '快捷键'}),
        ).not.toBeInTheDocument();
    });

    it('groups cache, desktop integration and about under system navigation', () => {
        renderSettingsWorkspace('cache');
        const navigation = within(
            screen.getByRole('navigation', {name: '设置导航'}),
        );
        const system = within(navigation.getByRole('group', {name: '系统'}));
        expect(
            system.getAllByRole('button').map((button) => button.textContent),
        ).toEqual(['缓存', '桌面集成', '版本信息']);
        const version = system.getByRole('button', {name: '版本信息'});
        fireEvent.click(version);
        expect(
            screen.getByRole('heading', {name: '版本信息'}),
        ).toBeInTheDocument();
        expect(screen.getByText(`版本 ${packageVersion}`)).toBeInTheDocument();
        expect(
            screen.getByRole('button', {name: '检查更新'}),
        ).toBeInTheDocument();
        expect(screen.queryByLabelText('本地缓存')).not.toBeInTheDocument();
    });

    it('updates the visible settings section when the initial section changes', () => {
        const {rerender} = renderSettingsWorkspace('shortcuts');

        rerender(
            <SettingsWorkspace
                commandRegistry={new CommandRegistry()}
                preferences={defaultReaderPreferences}
                openSessionCount={2}
                recentDocumentCount={3}
                initialSection="cache"
                onClose={vi.fn()}
                onSave={vi.fn()}
            />,
        );

        expect(screen.getByRole('heading', {name: '缓存'})).toBeInTheDocument();
        expect(
            screen.queryByRole('heading', {name: '快捷键'}),
        ).not.toBeInTheDocument();
    });

    it('keeps manual section navigation when the initial section value is unchanged', () => {
        const {rerender} = renderSettingsWorkspace('cache');

        fireEvent.click(screen.getByRole('button', {name: '快捷键'}));

        rerender(
            <SettingsWorkspace
                commandRegistry={new CommandRegistry()}
                preferences={defaultReaderPreferences}
                openSessionCount={2}
                recentDocumentCount={3}
                initialSection="cache"
                onClose={vi.fn()}
                onSave={vi.fn()}
            />,
        );

        expect(screen.getByRole('heading', {name: '快捷键'})).toBeInTheDocument();
        expect(
            screen.queryByRole('heading', {name: '缓存'}),
        ).not.toBeInTheDocument();
    });

    it('honors an explicit section request after resuming without discarding a dirty draft', () => {
        const {props, rerender} = renderSettingsWorkspace('appearance');
        fireEvent.click(screen.getByRole('checkbox', {name: /首页显示快速上手/}));
        fireEvent.click(screen.getByRole('button', {name: '缓存'}));
        rerender(<SettingsWorkspace {...props} navigationRequest={1}/>);
        expect(screen.getByRole('heading', {name: '外观'})).toBeInTheDocument();
        expect(
            screen.getByRole('checkbox', {name: /首页显示快速上手/}),
        ).not.toBeChecked();
        expect(props.onSave).not.toHaveBeenCalled();
    });

    it('preserves a dirty draft while incorporating unrelated preference changes made elsewhere', async () => {
        const {props, rerender} = renderSettingsWorkspace('appearance');
        fireEvent.click(
            screen.getByRole('checkbox', {name: /进入首页时显示欢迎语/}),
        );
        const external = {
            ...defaultReaderPreferences,
            theme: 'dark' as const,
            homeQuickTipsEnabled: false,
        };
        rerender(<SettingsWorkspace {...props} preferences={external}/>);
        expect(screen.getByRole('button', {name: '暗色'})).toHaveAttribute(
            'aria-pressed',
            'true',
        );
        expect(
            screen.getByRole('checkbox', {name: /进入首页时显示欢迎语/}),
        ).not.toBeChecked();
        expect(
            screen.getByRole('checkbox', {name: /首页显示快速上手/}),
        ).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(props.onSave).toHaveBeenCalledWith({
                ...external,
                homeWelcomeEnabled: false,
            }),
        );
    });

    it('keeps an edited field when that same preference changes elsewhere', async () => {
        const {props, rerender} = renderSettingsWorkspace('appearance');
        fireEvent.click(screen.getByRole('button', {name: '护眼色'}));
        const external = {
            ...defaultReaderPreferences,
            theme: 'dark' as const,
            homeQuickTipsEnabled: false,
        };
        rerender(<SettingsWorkspace {...props} preferences={external}/>);
        expect(screen.getByRole('button', {name: '护眼色'})).toHaveAttribute(
            'aria-pressed',
            'true',
        );
        expect(
            screen.getByRole('checkbox', {name: /首页显示快速上手/}),
        ).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(props.onSave).toHaveBeenCalledWith({
                ...external,
                theme: 'eye-care',
            }),
        );
    });

    it('merges unrelated shortcut changes without replacing an edited shortcut', async () => {
        const registry = new CommandRegistry();
        registry.register({
            id: 'file.open',
            label: 'Open File',
            shortcut: 'Meta+O',
            run: vi.fn(),
        });
        registry.register({
            id: 'tab.close',
            label: 'Close Tab',
            shortcut: 'Meta+W',
            run: vi.fn(),
        });
        const props = {
            commandRegistry: registry,
            preferences: defaultReaderPreferences,
            openSessionCount: 0,
            recentDocumentCount: 0,
            onClose: vi.fn(),
            onSave: vi.fn(),
        };
        const {rerender} = renderApp(<SettingsWorkspace {...props} />);
        fireEvent.click(screen.getByRole('checkbox', {name: '手动输入'}));
        fireEvent.change(screen.getByLabelText('Open File shortcut'), {
            target: {value: 'Meta+P'},
        });
        const external = {
            ...defaultReaderPreferences,
            shortcuts: {
                ...defaultReaderPreferences.shortcuts,
                'tab.close': 'Control+W',
            },
        };
        rerender(<SettingsWorkspace {...props} preferences={external}/>);
        expect(screen.getByLabelText('Open File shortcut')).toHaveValue('Meta+P');
        expect(screen.getByLabelText('Close Tab shortcut')).toHaveValue(
            'Control+W',
        );
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(props.onSave).toHaveBeenCalledWith({
                ...external,
                shortcuts: {...external.shortcuts, 'file.open': 'Meta+P'},
            }),
        );
    });

    it('retains edits made while a previous save is still pending', async () => {
        let finish!: () => void;
        const pending = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const onSave = vi
            .fn()
            .mockReturnValueOnce(pending)
            .mockResolvedValue(undefined);
        const props = {
            commandRegistry: new CommandRegistry(),
            preferences: defaultReaderPreferences,
            openSessionCount: 0,
            recentDocumentCount: 0,
            initialSection: 'appearance' as const,
            onClose: vi.fn(),
            onSave,
        };
        const {rerender} = renderApp(<SettingsWorkspace {...props} />);
        const welcome = screen.getByRole('checkbox', {
            name: /进入首页时显示欢迎语/,
        });
        const tips = screen.getByRole('checkbox', {name: /首页显示快速上手/});
        fireEvent.click(welcome);
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        expect(onSave).toHaveBeenCalledWith({
            ...defaultReaderPreferences,
            homeWelcomeEnabled: false,
        });
        fireEvent.click(welcome);
        fireEvent.click(tips);
        rerender(
            <SettingsWorkspace
                {...props}
                preferences={{...defaultReaderPreferences, homeWelcomeEnabled: false}}
            />,
        );
        await act(async () => {
            finish();
            await pending;
        });
        expect(welcome).toBeChecked();
        expect(tips).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() =>
            expect(onSave).toHaveBeenLastCalledWith({
                ...defaultReaderPreferences,
                homeQuickTipsEnabled: false,
            }),
        );
    });

    it('retains a failed draft and allows retry without starting duplicate saves', async () => {
        let fail!: (error: Error) => void;
        const pending = new Promise<void>((_resolve, reject) => {
            fail = reject;
        });
        const onSave = vi
            .fn()
            .mockReturnValueOnce(pending)
            .mockResolvedValue(undefined);
        renderApp(
            <SettingsWorkspace
                commandRegistry={new CommandRegistry()}
                preferences={defaultReaderPreferences}
                openSessionCount={0}
                recentDocumentCount={0}
                initialSection="appearance"
                onClose={vi.fn()}
                onSave={onSave}
            />,
        );
        fireEvent.click(
            screen.getByRole('checkbox', {name: /进入首页时显示欢迎语/}),
        );
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        expect(onSave).toHaveBeenCalledOnce();
        await act(async () => {
            fail(new Error('磁盘忙'));
            await pending.catch(() => undefined);
        });
        expect(screen.getByRole('alert')).toHaveTextContent('磁盘忙');
        expect(
            screen.getByRole('checkbox', {name: /进入首页时显示欢迎语/}),
        ).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '保存设置'}));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
        expect(onSave).toHaveBeenLastCalledWith({
            ...defaultReaderPreferences,
            homeWelcomeEnabled: false,
        });
    });
});
