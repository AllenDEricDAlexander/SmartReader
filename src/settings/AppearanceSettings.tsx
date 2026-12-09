import {Check} from 'lucide-react';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import {themeOptions} from '../preferences/themeOptions';
import {SettingsGroup, SettingsRow, SettingsSwitch,} from './SettingsPrimitives';

type AppearanceSettingsProps = {
    preferences: ReaderPreferences;
    onChange(preferences: ReaderPreferences): void;
};

export function AppearanceSettings({
                                       preferences,
                                       onChange,
                                   }: AppearanceSettingsProps) {
    return (
        <div className="settings-page-stack">
            <SettingsGroup
                title="界面主题"
                description="选择适合你的阅读环境。统一应用于软件页面和 PDF 阅读页面，保存设置后生效。"
            >
                <div
                    className="settings-theme-options"
                    role="group"
                    aria-label="界面主题"
                >
                    {(['light', 'dark', 'eye-care'] as const).map((theme) => {
                        const {id, label, Icon} = themeOptions.find(
                            (option) => option.id === theme,
                        )!;
                        return (
                            <button
                                key={id}
                                type="button"
                                className="settings-theme-card"
                                aria-pressed={preferences.theme === id}
                                onClick={() => onChange({...preferences, theme: id})}
                            >
                <span
                    className="settings-theme-preview"
                    data-theme={id}
                    aria-hidden="true"
                >
                  <span className="settings-theme-preview-sidebar">
                    <i/>
                    <i/>
                    <i/>
                  </span>
                  <span className="settings-theme-preview-content">
                    <i/>
                    <i/>
                    <span>
                      <i/>
                      <i/>
                    </span>
                  </span>
                </span>
                                <span className="settings-theme-label">
                  <Icon size={16} aria-hidden="true"/>
                                    {label}
                                    {preferences.theme === id ? (
                                        <Check size={15} aria-hidden="true"/>
                                    ) : null}
                </span>
                            </button>
                        );
                    })}
                </div>
            </SettingsGroup>
            <SettingsGroup
                title="首页显示"
                description="保留常用入口，让首页更适合你的工作方式。"
            >
                <SettingsRow
                    title="进入首页时显示欢迎语"
                    description="关闭首页欢迎语后，可在这里重新开启，保存设置后生效。"
                >
                    <SettingsSwitch
                        aria-label="进入首页时显示欢迎语"
                        checked={preferences.homeWelcomeEnabled}
                        onChange={(event) =>
                            onChange({
                                ...preferences,
                                homeWelcomeEnabled: event.target.checked,
                            })
                        }
                    />
                </SettingsRow>
                <SettingsRow
                    title="首页显示快速上手"
                    description="显示常用操作与阅读技巧，保存设置后生效。"
                >
                    <SettingsSwitch
                        aria-label="首页显示快速上手"
                        checked={preferences.homeQuickTipsEnabled}
                        onChange={(event) =>
                            onChange({
                                ...preferences,
                                homeQuickTipsEnabled: event.target.checked,
                            })
                        }
                    />
                </SettingsRow>
                <SettingsRow
                    title="首页显示桌面集成"
                    description="显示桌面文件打开与系统集成入口，保存设置后生效。"
                >
                    <SettingsSwitch
                        aria-label="首页显示桌面集成"
                        checked={preferences.homeDesktopIntegrationEnabled}
                        onChange={(event) =>
                            onChange({
                                ...preferences,
                                homeDesktopIntegrationEnabled: event.target.checked,
                            })
                        }
                    />
                </SettingsRow>
            </SettingsGroup>
        </div>
    );
}
