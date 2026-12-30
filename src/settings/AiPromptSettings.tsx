import {RotateCcw} from 'lucide-react';
import {type FormEvent, type KeyboardEvent, useId, useRef, useState} from 'react';
import {aiPromptKinds, defaultAiPrompts, maxAiPromptLength, resolveAiPrompt} from '../ai/aiPrompts';
import type {AiService} from '../ai/aiService';
import {useLibraryView} from '../app/ResearchContext';
import type {AiPromptKind, AiPromptOverrides} from '../library/libraryModels';
import {errorMessage, type LibraryService} from '../library/libraryService';
import {useUpdateBlocker} from '../updates/updateReadiness';
import {SettingsBadge, SettingsGroup} from './SettingsPrimitives';

const promptLabels: Record<AiPromptKind, string> = {
    library: '文献问答',
    direct: '模型直答',
    reader: '阅读抽屉',
};

export function AiPromptSettings({library, ai}: { library: LibraryService; ai: AiService }) {
    const view = useLibraryView(library);
    const overrides = view.snapshot.ai.prompts;
    const [kind, setKind] = useState<AiPromptKind>('library');
    const [drafts, setDrafts] = useState<AiPromptOverrides>({});
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState(false);
    const savingRef = useRef(false);
    const tabs = useRef<Partial<Record<AiPromptKind, HTMLButtonElement | null>>>({});
    const id = useId();
    const helpId = `${id}-help`;
    const countId = `${id}-count`;
    const value = drafts[kind] ?? resolveAiPrompt(kind, overrides);
    const trimmedValue = value.trim();
    const customized = Boolean(trimmedValue && trimmedValue !== defaultAiPrompts[kind]);
    const dirty = aiPromptKinds.some((item) => drafts[item] !== undefined && drafts[item] !== resolveAiPrompt(item, overrides));
    useUpdateBlocker(() => {
        if (savingRef.current) return 'AI 提示词正在保存，请等待保存完成后更新。';
        if (dirty) return 'AI 提示词有未保存的更改，请先保存或恢复原值后更新。';
    });

    function updateDraft(text: string) {
        setDrafts((current) => ({...current, [kind]: text}));
        setSaved(false);
        setError(null);
    }

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!view.loaded || !dirty || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setSaved(false);
        setError(null);
        try {
            await ai.savePromptOverrides(drafts);
            setDrafts({});
            setSaved(true);
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }

    function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const count = aiPromptKinds.length;
        let nextIndex: number;
        switch (event.key) {
            case 'ArrowRight':
                nextIndex = (index + 1) % count;
                break;
            case 'ArrowLeft':
                nextIndex = (index - 1 + count) % count;
                break;
            case 'Home':
                nextIndex = 0;
                break;
            case 'End':
                nextIndex = count - 1;
                break;
            default:
                return;
        }
        event.preventDefault();
        const next = aiPromptKinds[nextIndex];
        setKind(next);
        tabs.current[next]?.focus();
    }

    return (
        <form className="settings-ai-page" aria-label="Agent 提示词" onSubmit={(event) => void save(event)}>
            <SettingsGroup title="使用场景" description={
                <span id={helpId}>提示词按场景保存在本机，保存后从下一次提问生效。留空会使用内置默认。</span>
            }>
                <div className="settings-ai-block">
                    <div className="settings-prompt-tabs" role="tablist" aria-label="使用场景">
                        {aiPromptKinds.map((item, index) => {
                            const hasOverride = resolveAiPrompt(item, overrides) !== defaultAiPrompts[item];
                            return (
                                <button key={item} ref={(button) => {
                                    tabs.current[item] = button;
                                }}
                                        type="button" role="tab" id={`${id}-tab-${item}`}
                                        aria-controls={`${id}-panel-${item}`}
                                        aria-selected={kind === item}
                                        aria-description={hasOverride ? '已自定义' : undefined}
                                        tabIndex={kind === item ? 0 : -1} onClick={() => setKind(item)}
                                        onKeyDown={(event) => handleTabKey(event, index)}
                                >
                                    {promptLabels[item]}
                                    {hasOverride ? <span className="settings-prompt-dot" aria-hidden="true"/> : null}
                                </button>
                            );
                        })}
                    </div>
                    {aiPromptKinds.map((item) => (
                        <div key={item} id={`${id}-panel-${item}`} role="tabpanel" aria-labelledby={`${id}-tab-${item}`}
                             hidden={kind !== item} className={kind === item ? 'settings-prompt-panel' : undefined}
                        >
                            {kind === item ? (
                                <>
                                    <div className="settings-prompt-editor-header">
                                        <label htmlFor={`${id}-editor`}>{promptLabels[kind]}系统提示词</label>
                                        <div className="settings-prompt-editor-meta">
                                            <SettingsBadge
                                                tone={customized ? 'primary' : 'neutral'}>{customized ? '已自定义' : '内置默认'}</SettingsBadge>
                                            <span className="settings-prompt-counter"
                                                  id={countId}>{value.length} / {maxAiPromptLength}</span>
                                        </div>
                                    </div>
                                    <textarea className="settings-prompt-editor" id={`${id}-editor`} rows={10}
                                              spellCheck={false}
                                              maxLength={maxAiPromptLength} aria-describedby={`${helpId} ${countId}`}
                                              disabled={!view.loaded || saving}
                                              value={value} onChange={(event) => updateDraft(event.target.value)}
                                    />
                                </>
                            ) : null}
                        </div>
                    ))}
                </div>
                <div className="settings-ai-block settings-ai-subsection">
                    <div className="settings-prompt-actions">
                        <button type="submit" className="primary-action" disabled={!view.loaded || !dirty || saving}>
                            {saving ? '保存中…' : '保存提示词'}
                        </button>
                        <button type="button" disabled={!view.loaded || saving || value === defaultAiPrompts[kind]}
                                onClick={() => updateDraft(defaultAiPrompts[kind])}
                        >
                            <RotateCcw size={14} aria-hidden="true"/> 恢复此场景默认
                        </button>
                    </div>
                    {error || view.error ? <p className="settings-ai-feedback" data-tone="error"
                                              role="alert">{error ?? view.error}</p> : null}
                    {saved ?
                        <p className="settings-ai-feedback" data-tone="success" role="status">提示词已保存。</p> : null}
                    {!view.loaded && !view.error ? <p role="status">正在加载提示词…</p> : null}
                </div>
            </SettingsGroup>
        </form>
    );
}
