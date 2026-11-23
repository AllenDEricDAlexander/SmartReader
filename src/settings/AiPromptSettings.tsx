import { useState, type FormEvent } from 'react';
import { aiPromptKinds, defaultAiPrompts, maxAiPromptLength, resolveAiPrompt } from '../ai/aiPrompts';
import type { AiService } from '../ai/aiService';
import { useLibraryView } from '../app/ResearchContext';
import type { AiPromptKind, AiPromptOverrides } from '../library/libraryModels';
import { errorMessage, type LibraryService } from '../library/libraryService';
import '../ai/aiWorkspace.css';

const promptLabels: Record<AiPromptKind, string> = {
  library: '文献问答',
  direct: '模型直答',
  reader: '阅读抽屉',
};

export function AiPromptSettings({ library, ai }: { library: LibraryService; ai: AiService }) {
  const view = useLibraryView(library);
  const overrides = view.snapshot.ai.prompts;
  const [kind, setKind] = useState<AiPromptKind>('library');
  const [drafts, setDrafts] = useState<AiPromptOverrides>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = drafts[kind] ?? resolveAiPrompt(kind, overrides);
  const dirty = aiPromptKinds.some((item) => drafts[item] !== undefined && drafts[item] !== resolveAiPrompt(item, overrides));

  function updateDraft(text: string) {
    setDrafts((current) => ({ ...current, [kind]: text }));
    setSaved(false);
    setError(null);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view.loaded || !dirty || saving) return;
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
      setSaving(false);
    }
  }

  return (
    <form className="settings-card ai-settings" aria-labelledby="ai-prompt-settings-title" onSubmit={(event) => void save(event)}>
      <div className="ai-section-heading"><h2 id="ai-prompt-settings-title">Agent 提示词</h2></div>
      <p className="ai-muted" id="ai-prompt-settings-help">提示词按使用场景保存在本机，保存后从下一次提问生效。留空会使用内置默认。</p>
      <fieldset className="ai-provider-fields" disabled={!view.loaded || saving}>
        <label>
          <span>使用场景</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as AiPromptKind)}>
            {aiPromptKinds.map((item) => <option key={item} value={item}>{promptLabels[item]}</option>)}
          </select>
        </label>
        <label>
          <span>{promptLabels[kind]}系统提示词</span>
          <textarea rows={10} spellCheck={false} maxLength={maxAiPromptLength} aria-describedby="ai-prompt-settings-help"
            value={value} onChange={(event) => updateDraft(event.target.value)} />
        </label>
        <div className="ai-form-actions">
          <button type="submit" className="primary-action" disabled={!dirty}>{saving ? '保存中…' : '保存提示词'}</button>
          <button type="button" disabled={value === defaultAiPrompts[kind]} onClick={() => updateDraft(defaultAiPrompts[kind])}>恢复此场景默认</button>
        </div>
      </fieldset>
      {error || view.error ? <p className="settings-error" role="alert">{error ?? view.error}</p> : null}
      {saved ? <p className="ai-success-message" role="status">提示词已保存。</p> : null}
      {!view.loaded && !view.error ? <p role="status">正在加载提示词…</p> : null}
    </form>
  );
}
