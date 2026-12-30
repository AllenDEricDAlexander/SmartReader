import {useId} from 'react';
import {AppLogo} from '../components/AppLogo';
import type {HomeAppVersion} from '../home/homeTypes';
import {CheckUpdatesButton} from './CheckUpdatesButton';
import {SettingsBadge, SettingsGroup, SettingsRow} from './SettingsPrimitives';

type AboutSettingsProps = {
    appVersion: HomeAppVersion;
};

export function AboutSettings({appVersion}: AboutSettingsProps) {
    const brandTitleId = useId();

    return (
        <>
            <section className="settings-about-brand" aria-labelledby={brandTitleId}>
                <AppLogo size={68}/>
                <div className="settings-about-copy">
                    <div className="settings-about-identity">
                        <h2 id={brandTitleId}>SmartReader</h2>
                        <SettingsBadge
                            tone="neutral">版本 {appVersion.version}{appVersion.build ? ` (Build ${appVersion.build})` : ''}</SettingsBadge>
                    </div>
                    <p>本地优先 · 隐私安全 · 高效阅读</p>
                </div>
            </section>
            <SettingsGroup title="软件更新">
                <SettingsRow title="应用更新" description="检查最新发布版本，选择下载并安装更新。">
                    <CheckUpdatesButton/>
                </SettingsRow>
            </SettingsGroup>
        </>
    );
}
