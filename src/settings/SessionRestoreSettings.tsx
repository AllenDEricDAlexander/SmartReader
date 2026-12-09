import type {ReaderPreferences} from '../preferences/preferencesModels';
import {SettingsGroup, SettingsRow, SettingsSwitch,} from './SettingsPrimitives';

type SessionRestoreSettingsProps = {
    preferences: ReaderPreferences;
    onChange(preferences: ReaderPreferences): void;
};

export function SessionRestoreSettings({
                                           preferences,
                                           onChange,
                                       }: SessionRestoreSettingsProps) {
    return (
        <SettingsGroup
            title="启动与恢复"
            description="下次打开 SmartReader 时，继续上次的阅读进度。"
        >
            <SettingsRow
                title="启动时恢复上次阅读状态"
                description="保存打开的桌面文档、页码、缩放和侧栏状态。"
            >
                <SettingsSwitch
                    aria-label="启动时恢复上次阅读状态"
                    checked={preferences.sessionRestoreEnabled}
                    onChange={(event) =>
                        onChange({
                            ...preferences,
                            sessionRestoreEnabled: event.target.checked,
                        })
                    }
                />
            </SettingsRow>
            <SettingsRow
                title="恢复范围"
                description={
                    preferences.sessionRestoreEnabled
                        ? '选择启动时重新打开的文档。'
                        : '开启会话恢复后可调整范围。'
                }
                muted={!preferences.sessionRestoreEnabled}
            >
                <div className="settings-segmented" role="group" aria-label="恢复范围">
                    <button
                        type="button"
                        aria-pressed={preferences.restoreScope === 'active'}
                        disabled={!preferences.sessionRestoreEnabled}
                        onClick={() => onChange({...preferences, restoreScope: 'active'})}
                    >
                        当前文档
                    </button>
                    <button
                        type="button"
                        aria-pressed={preferences.restoreScope === 'all'}
                        disabled={!preferences.sessionRestoreEnabled}
                        onClick={() => onChange({...preferences, restoreScope: 'all'})}
                    >
                        全部标签
                    </button>
                    <button type="button" disabled title="即将支持">
                        最近项目 <small>即将支持</small>
                    </button>
                </div>
            </SettingsRow>
        </SettingsGroup>
    );
}
