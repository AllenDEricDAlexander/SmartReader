import {SettingsBadge, SettingsGroup, SettingsRow} from './SettingsPrimitives';

export function DesktopIntegrationSettings() {
    return (
        <SettingsGroup title="PDF 打开方式">
            <SettingsRow title="从系统打开文件"
                         description="在文件的「打开方式」中选择 SmartReader，PDF 会在阅读工作台中打开。">
                <SettingsBadge tone="success">已就绪</SettingsBadge>
            </SettingsRow>
            <SettingsRow title="PDF 文件关联"
                         description="安装后，可在系统设置中将 SmartReader 设为默认 PDF 阅读器。">
                <SettingsBadge tone="neutral">由系统管理</SettingsBadge>
            </SettingsRow>
        </SettingsGroup>
    );
}
