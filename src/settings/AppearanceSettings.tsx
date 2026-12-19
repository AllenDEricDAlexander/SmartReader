import type {ReaderPreferences} from '../preferences/preferencesModels';
import {themeOptions} from '../preferences/themeOptions';
import {SettingsGroup, SettingsRow, SettingsSwitch} from './SettingsPrimitives';
import './appearanceSettings.css';

type AppearanceSettingsProps = {
    preferences: ReaderPreferences;
    onChange(preferences: ReaderPreferences): void;
};

const homeOptions = [
    {key: 'homeWelcomeEnabled', title: '进入首页时显示欢迎语', description: '在首页顶部显示欢迎信息。'},
    {key: 'homeQuickTipsEnabled', title: '首页显示快速上手', description: '查看常用操作与阅读技巧。'},
    {key: 'homeDesktopIntegrationEnabled', title: '首页显示桌面集成', description: '查看 PDF 文件关联和默认打开方式。'},
] as const;

export function AppearanceSettings({preferences, onChange}: AppearanceSettingsProps) {
    return (
        <div className="settings-page-stack settings-appearance">
            <SettingsGroup title="界面主题" description="保存后同时应用于界面和 PDF 阅读页。">
                <div className="settings-theme-options" role="group" aria-label="界面主题">
                    {(['light', 'dark', 'eye-care'] as const).map(theme => {
                        const {id, label} = themeOptions.find(option => option.id === theme)!;
                        return (
                            <button key={id} type="button" className="settings-theme-card"
                                    aria-pressed={preferences.theme === id}
                                    onClick={() => onChange({...preferences, theme: id})}>
                                <span className="settings-theme-frame" aria-hidden="true">
                                    <span className="settings-theme-preview" data-theme={id}>
                                        <span className="settings-book-chapter">第一章　阅读与思考</span>
                                        <span className="settings-book-paragraph">
                                            阅读是一场与作者的对话。<span>每一次翻开书页，我们都能</span>在字里行间，<mark>看见不同的世界，也重新认识自己。</mark>
                                        </span>
                                        <span className="settings-book-folio">· 32 ·</span>
                                    </span>
                                </span>
                                <span className="settings-theme-label">{label}</span>
                            </button>
                        );
                    })}
                </div>
            </SettingsGroup>
            <SettingsGroup title="首页显示">
                {homeOptions.map(({key, title, description}) => (
                    <SettingsRow key={key} title={title} description={description}>
                        <SettingsSwitch aria-label={title} checked={preferences[key]}
                                        onChange={event => onChange({...preferences, [key]: event.target.checked})}/>
                    </SettingsRow>
                ))}
            </SettingsGroup>
        </div>
    );
}
