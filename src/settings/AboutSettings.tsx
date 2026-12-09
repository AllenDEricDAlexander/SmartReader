import {useId} from 'react';
import appLogoUrl from '../../favicon.png';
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
                <img className="app-logo" src={appLogoUrl} width={68} height={68} alt=""/>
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
                <SettingsRow title="应用更新" description="查看当前版本的更新检查状态。">
                    <CheckUpdatesButton/>
                </SettingsRow>
            </SettingsGroup>
        </>
    );
}
