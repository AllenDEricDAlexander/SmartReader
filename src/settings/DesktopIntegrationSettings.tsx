import {SettingsBadge, SettingsGroup, SettingsRow} from './SettingsPrimitives';

export function DesktopIntegrationSettings() {
    return (
        <SettingsGroup title="PDF 打开方式">
            <SettingsRow title="Open With"
                         description="已监听桌面打开事件。系统传入 PDF 路径后，会复用阅读工作区打开文件。">
                <SettingsBadge tone="success">已就绪</SettingsBadge>
            </SettingsRow>
            <SettingsRow title="PDF 文件关联"
                         description="安装包负责注册 PDF 文件类型。可在系统中修改 PDF 的默认打开方式。">
                <SettingsBadge tone="neutral">需安装包配置</SettingsBadge>
            </SettingsRow>
        </SettingsGroup>
    );
}
