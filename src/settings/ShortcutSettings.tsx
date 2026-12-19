import {Pencil, RotateCcw, Search, X} from 'lucide-react';
import {type KeyboardEvent, useRef, useState} from 'react';
import {type Command, type CommandId, type CommandRegistry, defaultShortcutAliases} from '../commands/commandRegistry';
import {getShortcutFromKeyboardEvent} from '../commands/shortcutController';
import type {ReaderPreferences} from '../preferences/preferencesModels';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {SettingsBadge, SettingsGroup, SettingsRow, SettingsSwitch} from './SettingsPrimitives';

type ShortcutSettingsProps = {
    commandRegistry: CommandRegistry;
    preferences: ReaderPreferences;
    onChange(preferences: ReaderPreferences): void;
};

const commandNames: Record<CommandId, string> = {
    'file.open': '打开文件',
    'tab.close': '关闭标签页',
    'find.open': '文内查找',
    'find.next': '查找下一个',
    'find.previous': '查找上一个',
    'global.search.open': '全局搜索',
    'sidebar.toggle': '切换侧栏',
    'zoom.in': '放大',
    'zoom.out': '缩小',
    'zoom.fitWidth': '适合宽度',
    'zoom.fitPage': '适合页面',
    'history.back': '后退',
    'history.forward': '前进',
    'tab.next': '下一个标签页',
    'tab.previous': '上一个标签页',
    'bookmark.add': '添加书签',
    'annotation.note': '添加笔记',
    'preferences.open': '打开设置',
    'annotation.export': '导出批注',
    'annotation.import': '导入批注',
    'page.focus': '跳转到页码',
};

const keycapLabels = new Map([
    ['Meta', '⌘'],
    ['Control', 'Ctrl'],
    ['ArrowUp', '↑'],
    ['ArrowDown', '↓'],
    ['ArrowLeft', '←'],
    ['ArrowRight', '→'],
    [' ', 'Space'],
]);

const modifierKeys = new Set([
    'Control', 'Shift', 'Meta', 'Alt', 'AltGraph', 'OS', 'Fn', 'FnLock', 'CapsLock', 'NumLock', 'ScrollLock',
]);

function shortcutKeys(shortcut: string): string[] {
    // A literal plus key is also represented by a plus in the saved shortcut.
    if (shortcut === '+') return ['+'];
    if (shortcut.endsWith('++')) return [...shortcut.slice(0, -2).split('+'), '+'];
    return shortcut.split('+');
}

function normalizeShortcutSearch(text: string) {
    return text.toLowerCase().replace(/\s+/g, '').replace(/⌘\+?/g, 'meta+')
        .replace(/(?:cmd|command)\+/g, 'meta+').replace(/ctrl/g, 'control');
}

function commandBindings(command: Command, shortcut: string | null) {
    if (!shortcut) return [];
    const aliases = shortcut === command.shortcut ? command.shortcutAliases ?? [] : [];
    return [...new Set([shortcut, ...defaultShortcutAliases(command.id, shortcut), ...aliases])];
}

export function ShortcutSettings({commandRegistry, preferences, onChange}: ShortcutSettingsProps) {
    const [editing, setEditing] = useState(false);
    const [query, setQuery] = useState('');
    const [recording, setRecording] = useState<CommandId | null>(null);
    const recordButtons = useRef(new Map<CommandId, HTMLButtonElement>());
    const capturedKey = useRef<string | null>(null);
    const commands = commandRegistry.list();
    const commandsByBinding = new Map<string, Command[]>();
    const bindingsById = new Map<CommandId, string[]>();

    for (const command of commands) {
        const bindings = commandBindings(command, preferences.shortcuts[command.id]);
        bindingsById.set(command.id, bindings);
        for (const binding of bindings) {
            const existing = commandsByBinding.get(binding) ?? [];
            existing.push(command);
            commandsByBinding.set(binding, existing);
        }
    }

    const conflicts = [...commandsByBinding].filter(([, boundCommands]) => boundCommands.length > 1);
    const conflictingCommands = new Set(conflicts.flatMap(([, boundCommands]) => boundCommands.map(({id}) => id)));
    const search = query.trim().toLowerCase();
    const shortcutSearch = normalizeShortcutSearch(search);
    const filtered = commands.filter(({label, id}) =>
            commandNames[id].includes(search) || label.toLowerCase().includes(search) || id.toLowerCase().includes(search)
            || bindingsById.get(id)?.some((binding) => {
                const keycaps = shortcutKeys(binding).map((key) => keycapLabels.get(key) ?? key).join('+');
                return [binding, keycaps].some((value) => normalizeShortcutSearch(value).includes(shortcutSearch));
            }),
    );

    function setShortcut(id: CommandId, shortcut: string | null) {
        if (preferences.shortcuts[id] !== shortcut) {
            onChange({...preferences, shortcuts: {...preferences.shortcuts, [id]: shortcut}});
        }
    }

    function startRecording(id: CommandId) {
        recordButtons.current.get(id)?.focus();
        setRecording(id);
    }

    function handleRecording(event: KeyboardEvent<HTMLButtonElement>, id: CommandId) {
        const {key, altKey, ctrlKey, metaKey, shiftKey, nativeEvent} = event;
        if (recording !== id) {
            if (event.repeat && capturedKey.current === key) {
                event.stopPropagation();
                event.preventDefault();
            }
            return;
        }

        event.stopPropagation();
        const modified = altKey || ctrlKey || metaKey || shiftKey;
        // Keep ordinary Tab navigation available when a binding is being recorded.
        if (key === 'Tab' && !altKey && !ctrlKey && !metaKey) return;

        event.preventDefault();
        if (nativeEvent.isComposing || event.keyCode === 229 || event.repeat || modifierKeys.has(key)
            || ['Dead', 'Process', 'Unidentified'].includes(key) || !key) return;

        capturedKey.current = key;
        setRecording(null);
        if (key !== 'Escape') {
            setShortcut(id, key === 'Backspace' && !modified ? null : getShortcutFromKeyboardEvent(nativeEvent));
        }
    }

    return (
        <SettingsGroup
            title="命令列表"
            description="点击按键录制，按 Esc 取消，按 Backspace 清除。"
        >
            <div className="settings-shortcut-toolbar">
                <label className="settings-shortcut-search">
                    <Search size={15} aria-hidden="true"/>
                    <input
                        type="search"
                        aria-label="搜索快捷键"
                        placeholder="搜索操作、命令或快捷键"
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value);
                            setRecording(null);
                        }}
                    />
                </label>
                {conflicts.length === 0 ? (
                    <SettingsBadge tone="success"><span title="无冲突">当前没有快捷键冲突。</span></SettingsBadge>
                ) : (
                    <SettingsBadge tone="warning">{conflicts.length} 处冲突</SettingsBadge>
                )}
                <label className="settings-shortcut-edit">
                    <SettingsSwitch
                        checked={editing}
                        onChange={(event) => {
                            setEditing(event.target.checked);
                            setRecording(null);
                        }}
                    />
                    手动输入
                </label>
            </div>
            {conflicts.length > 0 ? (
                <div className="settings-shortcut-conflicts" role="status">
                    <strong>快捷键冲突</strong>
                    {conflicts.map(([binding, boundCommands]) => (
                        <span key={binding}>{binding}: {boundCommands.map(({label}) => label).join('、')}</span>
                    ))}
                </div>
            ) : null}
            {filtered.length === 0 ? (
                <p className="settings-shortcut-empty" role="status">
                    {search ? '未找到匹配的快捷键。' : '暂无可配置的快捷键。'}
                </p>
            ) : filtered.map(({id, label}) => {
                const shortcut = preferences.shortcuts[id];
                const defaults = defaultReaderPreferences.shortcuts[id];
                const hasConflict = conflictingCommands.has(id);
                const isRecording = recording === id;
                return (
                    <SettingsRow
                        key={id}
                        className={hasConflict ? 'settings-shortcut-row settings-shortcut-row-conflict' : 'settings-shortcut-row'}
                        title={<span className="settings-shortcut-row-title">
                            {commandNames[id]}
                            <small title={id}>{label}</small>
                            {hasConflict ? <SettingsBadge tone="warning">冲突</SettingsBadge> : null}
            </span>}
                        description={editing ? <code>{id}</code> : undefined}
                    >
                        <div className="settings-shortcut-controls">
                            <button
                                ref={(node) => {
                                    if (node) recordButtons.current.set(id, node);
                                    else recordButtons.current.delete(id);
                                }}
                                type="button"
                                className="settings-shortcut-record"
                                aria-pressed={isRecording}
                                aria-label={`录制 ${label}`}
                                aria-description={isRecording ? '按下组合键。Esc 取消，Backspace 清除。' : `当前快捷键：${shortcut || '未设置'}`}
                                title={isRecording ? 'Esc 取消 · Backspace 清除' : shortcut || '点击录制快捷键'}
                                onClick={() => isRecording ? setRecording(null) : startRecording(id)}
                                onKeyDown={(event) => handleRecording(event, id)}
                                onKeyUp={(event) => {
                                    if (capturedKey.current === event.key) capturedKey.current = null;
                                }}
                                onBlur={() => {
                                    capturedKey.current = null;
                                    setRecording((current) => current === id ? null : current);
                                }}
                            >
                                {isRecording ? '按下组合键…' : shortcut ? (
                                    <span className="settings-shortcut-keycaps">
                    {shortcutKeys(shortcut).map((key, index) => <kbd key={index}>{keycapLabels.get(key) ?? key}</kbd>)}
                  </span>
                                ) : <span className="settings-shortcut-unset">未设置</span>}
                            </button>
                            {editing ? (
                                <input
                                    className="settings-shortcut-input"
                                    aria-label={`${label} shortcut`}
                                    value={shortcut ?? ''}
                                    placeholder="未设置"
                                    spellCheck={false}
                                    onChange={(event) => setShortcut(id, event.target.value.trim() || null)}
                                />
                            ) : null}
                            <span className="settings-shortcut-actions">
                <button type="button" aria-label={`编辑 ${label}`} title="录制快捷键"
                        onClick={() => startRecording(id)}>
                  <Pencil size={14} aria-hidden="true"/>
                </button>
                                {editing ? <>
                                    <button type="button" aria-label={`清除 ${label}`} title="清除快捷键"
                                            disabled={!shortcut} onClick={() => setShortcut(id, null)}>
                                        <X size={14} aria-hidden="true"/>
                                    </button>
                                    <button type="button" aria-label={`恢复 ${label} 默认快捷键`} title="恢复默认快捷键"
                                            disabled={shortcut === defaults} onClick={() => setShortcut(id, defaults)}>
                                        <RotateCcw size={14} aria-hidden="true"/>
                                    </button>
                                </> : null}
              </span>
                        </div>
                    </SettingsRow>
                );
            })}
        </SettingsGroup>
    );
}
