import {ChevronLeft, ChevronRight, Cloud, Database, KeyRound, Layers3, Plus, Server, ShieldCheck, SlidersHorizontal, Trash2} from 'lucide-react';
import {type FormEvent, useEffect, useId, useRef, useState, useSyncExternalStore} from 'react';
import type {AiService} from '../ai/aiService';
import {isProviderReady} from '../ai/readerProviderSelection';
import {type AiProviderProfile, MAX_AI_TOKEN_LIMIT, providerModels} from '../library/libraryModels';
import {errorMessage, type LibraryService} from '../library/libraryService';
import {SettingsBadge, SettingsGroup, SettingsRow, SettingsSwitch} from './SettingsPrimitives';
import './aiSettings.css';

type AiSettingsProps = { library: LibraryService; ai: AiService };
type ProviderDraft = {
    id?: string;
    name: string;
    baseUrl: string;
    model: string;
    models: string;
    embeddingModel: string;
    embeddingBaseUrl: string;
    rerankModel: string;
    rerankBaseUrl: string;
    maxTokens: string;
    contextWindow: string;
    temperature: string;
    thinkingMode: NonNullable<AiProviderProfile['thinkingMode']>;
};
type Action = 'save' | 'select' | 'remove' | 'unlock' | 'test' | 'embedding' | 'forget' | 'knowledge' | 'automatic';
type FeedbackArea = 'provider' | 'knowledge' | 'automatic';

function keyState(provider: AiProviderProfile, keyProviderIds: readonly string[]) {
    if (!isProviderReady(provider, keyProviderIds)) return {id: 'locked', label: '待解锁', tone: 'warning'} as const;
    if (keyProviderIds.includes(provider.id) || provider.storedKey) return {
        id: 'ready',
        label: '已就绪',
        tone: 'success'
    } as const;
    return {id: 'keyless', label: '无鉴权直连', tone: 'neutral'} as const;
}

function providerDraft(provider?: AiProviderProfile): ProviderDraft {
    return {
        id: provider?.id,
        name: provider?.name ?? '',
        baseUrl: provider?.baseUrl ?? '',
        model: provider?.model ?? '',
        models: provider ? providerModels(provider).filter((model) => model !== provider.model).join('\n') : '',
        embeddingModel: provider?.embeddingModel ?? '',
        embeddingBaseUrl: provider?.embeddingBaseUrl ?? '',
        rerankModel: provider?.rerankModel ?? '',
        rerankBaseUrl: provider?.rerankBaseUrl ?? '',
        maxTokens: provider?.maxTokens?.toString() ?? '',
        contextWindow: provider?.contextWindow?.toString() ?? '',
        temperature: provider?.temperature?.toString() ?? '',
        thinkingMode: provider?.thinkingMode ?? 'auto',
    };
}

function optionalNumber(value: string): number | undefined {
    return value.trim() === '' ? undefined : Number(value);
}

export function AiSettings({library, ai}: AiSettingsProps) {
    const libraryView = useSyncExternalStore(library.subscribe, library.getView);
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const settings = libraryView.snapshot.ai;
    const currentProviderId = activity.conversationSelection ? activity.conversationSelection.providerId : settings.activeProviderId;
    const [draft, setDraft] = useState<ProviderDraft>(() => providerDraft(
        settings.providers.find((provider) => provider.id === currentProviderId),
    ));
    const [apiKey, setApiKey] = useState('');
    const [keyMemory, setKeyMemory] = useState<'session' | 'device' | 'password'>('session');
    const [savePassword, setSavePassword] = useState('');
    const [unlockPassword, setUnlockPassword] = useState('');
    const [knowledgeDraft, setKnowledgeDraft] = useState(settings.knowledge ?? {
        backend: 'local' as 'local' | 'milvus',
        milvusUrl: ''
    });
    const [milvusToken, setMilvusToken] = useState('');
    const [busy, setBusy] = useState<Action | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [feedbackArea, setFeedbackArea] = useState<FeedbackArea>('provider');
    const mounted = useRef(true);
    const operation = useRef(0);
    const operationInFlight = useRef(false);
    const selectedInitially = useRef(libraryView.loaded);
    const providerNameRef = useRef<HTMLInputElement>(null);
    const providerListRef = useRef<HTMLDivElement>(null);
    const selectedProviderRef = useRef<HTMLButtonElement>(null);
    const [providerListScroll, setProviderListScroll] = useState({before: false, after: false});
    const unlockFormId = useId();
    const apiKeyHelpId = useId();
    const generationHelpId = useId();
    const rerankHelpId = useId();
    const selected = settings.providers.find((provider) => provider.id === draft.id);
    const hasKey = selected ? activity.keyProviderIds.includes(selected.id) : false;
    const hasConfiguredKey = Boolean(hasKey || selected?.savedKey || selected?.storedKey);
    const selectedKeyState = selected ? keyState(selected, activity.keyProviderIds) : null;
    const selectedLocked = selected && !isProviderReady(selected, activity.keyProviderIds);
    const active = settings.providers.find((provider) => provider.id === currentProviderId);
    const activeLocked = active && !isProviderReady(active, activity.keyProviderIds);
    const activeReady = Boolean(active && providerModels(active).includes(activity.conversationSelection?.model ?? active.model)
        && !activeLocked);
    const savedDraft = providerDraft(selected);
    const dirty = !selected || Boolean(apiKey) || (Object.keys(savedDraft) as Array<keyof ProviderDraft>)
        .some((field) => draft[field] !== savedDraft[field]);
    const disabled = Boolean(busy) || !libraryView.loaded;

    useEffect(() => {
        mounted.current = true;
        void library.initialize().catch(() => undefined); // LibraryService publishes load failures in its subscribed view.
        return () => {
            mounted.current = false;
            operation.current += 1;
            operationInFlight.current = false;
        };
    }, [library]);

    useEffect(() => {
        if (libraryView.loaded && !selectedInitially.current) {
            selectedInitially.current = true;
            setDraft(providerDraft(settings.providers.find((provider) => provider.id === currentProviderId)));
            setKnowledgeDraft(settings.knowledge ?? {backend: 'local', milvusUrl: ''});
        }
    }, [libraryView.loaded, settings, currentProviderId]);

    useEffect(() => {
        const list = providerListRef.current;
        if (!list) return;
        const measure = () => {
            const before = list.scrollLeft > 1;
            const after = list.scrollWidth - list.clientWidth - list.scrollLeft > 1;
            setProviderListScroll((previous) => previous.before === before && previous.after === after
                ? previous : {before, after});
        };
        measure();
        list.addEventListener('scroll', measure, {passive: true});
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(list);
        return () => {
            list.removeEventListener('scroll', measure);
            observer?.disconnect();
        };
    }, [settings.providers.length]);

    useEffect(() => {
        const list = providerListRef.current;
        const button = selectedProviderRef.current;
        if (!list || !button) return;
        const listBounds = list.getBoundingClientRect();
        const buttonBounds = button.getBoundingClientRect();
        // Keep the selected provider visible without moving the page's vertical scroll position.
        if (buttonBounds.left < listBounds.left) list.scrollLeft += buttonBounds.left - listBounds.left;
        if (buttonBounds.right > listBounds.right) list.scrollLeft += buttonBounds.right - listBounds.right;
    }, [draft.id, settings.providers.length]);

    function selectDraft(provider?: AiProviderProfile) {
        setDraft(providerDraft(provider));
        setApiKey('');
        setKeyMemory('session');
        setSavePassword('');
        setUnlockPassword('');
        setError(null);
        setNotice(null);
    }

    async function runAction<T>(name: Action, action: () => Promise<T>, onSuccess: (value: T) => void) {
        if (operationInFlight.current || !libraryView.loaded) return;
        const generation = ++operation.current;
        operationInFlight.current = true;
        setBusy(name);
        setError(null);
        setNotice(null);
        setFeedbackArea(name === 'knowledge' || name === 'automatic' ? name : 'provider');
        try {
            const result = await action();
            if (mounted.current && generation === operation.current) onSuccess(result);
        } catch (failure) {
            if (mounted.current && generation === operation.current) {
                let message = errorMessage(failure);
                for (const secret of [apiKey.trim(), savePassword, unlockPassword, milvusToken.trim()]) {
                    if (secret) message = message.replaceAll(secret, '••••');
                }
                setError(message);
            }
        } finally {
            if (mounted.current && generation === operation.current) {
                operationInFlight.current = false;
                setBusy(null);
            }
        }
    }

    function saveProvider(event: FormEvent) {
        event.preventDefault();
        if (operationInFlight.current || !libraryView.loaded) return;
        setFeedbackArea('provider');
        setNotice(null);
        const key = apiKey.trim();
        if (key && keyMemory === 'password' && (!savePassword.trim() || savePassword.length < 8)) {
            setError('密钥保存密码至少 8 个字符。');
            return;
        }
        if (!key && keyMemory !== 'session') {
            setError('保存密钥前请先输入 API Key。');
            return;
        }
        const remembered = keyMemory === 'device';
        void runAction('save', () => ai.saveProvider(
            {
                ...draft,
                models: draft.models.split(/\r?\n/),
                maxTokens: optionalNumber(draft.maxTokens),
                contextWindow: optionalNumber(draft.contextWindow),
                temperature: optionalNumber(draft.temperature),
                thinkingMode: draft.thinkingMode === 'auto' ? undefined : draft.thinkingMode,
            },
            key || undefined,
            key && keyMemory === 'password' ? savePassword : undefined,
            key ? remembered : undefined,
        ), (provider) => {
            selectDraft(provider);
            setNotice(remembered ? '厂商配置已保存，密钥会在本机保留。' : '厂商配置已保存。');
        });
    }

    function renderFeedback(area: FeedbackArea) {
        if (area !== feedbackArea) return null;
        if (error) {
            return <p className="settings-ai-feedback" data-tone="error" role="alert">{error}</p>;
        }
        return notice ? <p className="settings-ai-feedback" data-tone="success" role="status">{notice}</p> : null;
    }

    return (
        <section className="settings-ai-page" aria-label="AI 厂商设置">
            {!error && libraryView.error ?
                <p className="settings-ai-feedback" data-tone="error" role="alert">{libraryView.error}</p> : null}
            {!libraryView.loaded && !libraryView.error ? <p role="status">正在加载 AI 设置…</p> : null}

            {selected && selectedLocked ? (
                <form id={unlockFormId} hidden onSubmit={(event) => {
                    event.preventDefault();
                    if (!unlockPassword) return;
                    void runAction('unlock', () => ai.unlockSavedKey(selected.id, unlockPassword), () => {
                        setUnlockPassword('');
                        setNotice('密钥已解锁，仅在当前会话可用。');
                    });
                }}/>
            ) : null}
            <div className="ai-provider-layout">
                <section className="ai-provider-directory" role="group" aria-label="选择厂商配置">
                    <header>
                        <div className="ai-provider-directory-title">
                            <h2>模型厂商</h2>
                            <span>{settings.providers.length} 个</span>
                        </div>
                        <div className="ai-provider-directory-actions">
                            {(providerListScroll.before || providerListScroll.after) && (
                                <div className="ai-provider-scroll-controls">
                                    <button type="button" className="settings-icon-button" aria-label="向左滚动厂商"
                                            disabled={!providerListScroll.before}
                                            onClick={() => providerListRef.current?.scrollBy({left: -220, behavior: 'instant'})}>
                                        <ChevronLeft size={15} aria-hidden="true"/>
                                    </button>
                                    <button type="button" className="settings-icon-button" aria-label="向右滚动厂商"
                                            disabled={!providerListScroll.after}
                                            onClick={() => providerListRef.current?.scrollBy({left: 220, behavior: 'instant'})}>
                                        <ChevronRight size={15} aria-hidden="true"/>
                                    </button>
                                </div>
                            )}
                            <button type="button" className="ai-provider-add" aria-pressed={!draft.id} disabled={disabled}
                                    onClick={() => {
                                        if (draft.id) selectDraft();
                                        providerNameRef.current?.focus();
                                    }}>
                                <Plus size={15} aria-hidden="true"/> 新增厂商
                            </button>
                        </div>
                    </header>
                    <div ref={providerListRef} className="ai-provider-list">
                        {settings.providers.map((provider) => {
                            const state = keyState(provider, activity.keyProviderIds);
                            const additionalModels = providerModels(provider).length - 1;
                            return (
                                <button key={provider.id} type="button" className="ai-provider-option"
                                        ref={provider.id === draft.id ? selectedProviderRef : undefined}
                                        aria-pressed={provider.id === draft.id} disabled={disabled}
                                        onClick={() => {
                                            if (provider.id === draft.id) return;
                                            selectDraft(provider);
                                        }}>
                                    <span className="ai-provider-icon"><Server size={16} aria-hidden="true"/></span>
                                    <span className="ai-provider-option-copy">
                                        <span className="ai-provider-option-name">
                                            <strong title={provider.name}>{provider.name}</strong>
                                            {provider.id === currentProviderId ? <span className="ai-provider-active">当前使用</span> : null}
                                        </span>
                                        <span className="ai-provider-model-line">
                                            <span title={provider.model}>{provider.model}</span>
                                            {additionalModels > 0 ? (
                                                <span title={`另有 ${additionalModels} 个模型`}>+{additionalModels}</span>
                                            ) : null}
                                        </span>
                                        <span className="settings-ai-key-state" data-state={state.id}>{state.label}</span>
                                    </span>
                                </button>
                            );
                        })}
                        {settings.providers.length === 0 && libraryView.loaded ? <p className="ai-provider-empty">添加厂商后即可启用 AI 问答。</p> : null}
                    </div>
                </section>
                <form className="ai-provider-editor" aria-label="AI 厂商配置" onSubmit={saveProvider}>
                    <fieldset className="settings-ai-form" disabled={disabled}>
                        <header className="ai-provider-editor-heading">
                            <div className="ai-provider-editor-toolbar">
                                <div>
                                    <div className="ai-provider-editor-title">
                                        <h2>{selected?.name ?? '新增厂商配置'}</h2>
                                        {selected && dirty ? <SettingsBadge tone="warning">未保存</SettingsBadge> : null}
                                        <p>OpenAI 兼容接口</p>
                                    </div>
                                </div>
                                <div className="ai-provider-toolbar-actions">
                                    {selected && selected.id !== currentProviderId ? (
                                        <button type="button" disabled={dirty}
                                                onClick={() => void runAction('select', () => ai.selectProvider(selected.id), () => setNotice('已切换当前 AI 厂商。'))}
                                        >
                                            设为当前厂商
                                        </button>
                                    ) : null}
                                    <button type="submit" className="primary-action">
                                        {busy === 'save' ? '保存中…' : '保存厂商配置'}
                                    </button>
                                </div>
                            </div>
                            {renderFeedback('provider')}
                        </header>
                        <section className="ai-provider-section" aria-label="接口与模型配置">
                            <h3>接口与聊天模型</h3>
                            <div className="settings-ai-block settings-ai-form-grid ai-interface-grid">
                                <label>
                                    <span>厂商名称</span>
                                    <input
                                        ref={providerNameRef} aria-label="厂商名称" required maxLength={80}
                                        value={draft.name}
                                        placeholder="例如：本地模型服务"
                                        onChange={(event) => setDraft({...draft, name: event.target.value})}
                                    />
                                </label>
                                <label>
                                    <span>Base URL</span>
                                    <input aria-label="Base URL" type="url" required value={draft.baseUrl}
                                           placeholder="https://api.example.com/v1" spellCheck={false}
                                           onChange={(event) => setDraft({...draft, baseUrl: event.target.value})}
                                    />
                                </label>
                                <label>
                                    <span>默认聊天模型</span>
                                    <input aria-label="模型名称" required maxLength={200} value={draft.model}
                                           placeholder="填写厂商提供的模型名称"
                                           onChange={(event) => setDraft({...draft, model: event.target.value})}
                                    />
                                </label>
                                <label>
                                    <span>其他可选模型</span>
                                    <textarea aria-label="其他可选模型" rows={2} value={draft.models} spellCheck={false}
                                              placeholder="每行填写一个模型名称"
                                              onChange={(event) => setDraft({...draft, models: event.target.value})}
                                    />
                                    <small>每行一个模型，使用此厂商的接口和密钥。</small>
                                </label>
                            </div>
                        </section>
                        <section className="ai-provider-section" aria-label="密钥与连接验证">
                            <div className="ai-provider-section-heading ai-provider-security-heading">
                                <h3><KeyRound size={15} aria-hidden="true"/> 密钥与连接</h3>
                                <SettingsBadge tone={selectedKeyState?.tone}>
                                    {selectedKeyState?.label ?? '未配置'}
                                </SettingsBadge>
                            </div>
                            <div className="settings-ai-block settings-ai-form-grid">
                                <label>
                                    <span>API Key <small id={apiKeyHelpId}>可选（本地或免鉴权服务可留空）</small></span>
                                    <input aria-label="API Key" aria-describedby={apiKeyHelpId} type="password"
                                           autoComplete="off" spellCheck={false} value={apiKey}
                                           placeholder={hasConfiguredKey ? '留空保留当前密钥' : '输入厂商 API Key'}
                                           onChange={(event) => setApiKey(event.target.value)}
                                    />
                                </label>
                                <label>
                                    <span>密钥保存方式</span>
                                    <select aria-label="密钥保存方式" value={keyMemory}
                                            onChange={(event) => {
                                                setKeyMemory(event.target.value as typeof keyMemory);
                                                setSavePassword('');
                                            }}
                                    >
                                        <option value="session">仅本次会话（重启后需重新输入）</option>
                                        <option value="device">在本机记住（重启后自动可用）</option>
                                        <option value="password">加密保存（重启后用密码解锁）</option>
                                    </select>
                                </label>
                                {keyMemory === 'password' ? (
                                    <label className="settings-ai-full-width">
                                        <span>密钥保存密码</span>
                                        <input aria-label="密钥保存密码" type="password" autoComplete="new-password"
                                               required={Boolean(apiKey.trim())} minLength={8} value={savePassword}
                                               placeholder="至少 8 个字符，重启后用于解锁"
                                               onChange={(event) => setSavePassword(event.target.value)}
                                        />
                                    </label>
                                ) : null}
                                <p className="settings-ai-full-width">
                                    {keyMemory === 'device'
                                        ? '密钥会以明文保存在本机文献库中，能读取该文件的程序也可读取密钥。共用电脑请使用加密保存。'
                                        : keyMemory === 'password'
                                            ? '密钥加密保存在本机，每次启动需要输入密码解锁。'
                                            : '密钥仅保留在本次会话内存中，重启后需要重新输入。'}
                                    {' '}此处仅设置新输入的密钥。留空时沿用原密钥，更换聊天、向量或重排序服务地址会清除旧密钥。
                                </p>
                            </div>

                            {selected ? (
                                <div className="ai-provider-connection">
                                    <div className="settings-ai-actions">
                                        <strong>{selected.storedKey ? '密钥已在本机保存，启动即可用' : hasKey ? '密钥已在当前会话可用' : selectedLocked ? '已加密保存，待解锁' : '未配置密钥（无鉴权直连，适用于本地模型服务）'}</strong>
                                    </div>
                                    {selectedLocked ? (
                                        <div className="settings-ai-unlock" role="group" aria-label="解锁已保存的密钥">
                                            <label>
                                                <span>密钥解锁密码</span>
                                                <input form={unlockFormId} aria-label="密钥解锁密码" type="password"
                                                       autoComplete="current-password" value={unlockPassword}
                                                       onChange={(event) => setUnlockPassword(event.target.value)}
                                                />
                                            </label>
                                            <button type="submit" form={unlockFormId}
                                                    disabled={disabled || !unlockPassword}>
                                                {busy === 'unlock' ? '解锁中…' : '解锁密钥'}
                                            </button>
                                        </div>
                                    ) : null}
                                    <div className="settings-ai-actions">
                                        <button type="button" disabled={dirty || selectedLocked}
                                                onClick={() => void runAction('test', () => ai.testConnection(selected.id), () => setNotice('连接验证成功。'))}
                                        >
                                            {busy === 'test' ? '正在验证…' : '验证连接'}
                                        </button>
                                        <button type="button" disabled={dirty || selectedLocked || !selected.embeddingModel}
                                                onClick={() => void runAction('embedding', () => ai.testEmbeddingConnection(selected.id), (dimension) => setNotice(`向量模型验证成功，维度 ${dimension}。`))}
                                        >
                                            {busy === 'embedding' ? '验证向量中…' : '验证向量模型'}
                                        </button>
                                        {hasConfiguredKey ? (
                                            <button type="button"
                                                    onClick={() => void runAction('forget', () => ai.forgetKey(selected.id), () => {
                                                        setApiKey('');
                                                        setUnlockPassword('');
                                                        setSavePassword('');
                                                        setKeyMemory('session');
                                                        setNotice('会话密钥、本机密钥和加密保存的密钥均已清除。');
                                                    })}>
                                                忘记密钥
                                            </button>
                                        ) : null}
                                    </div>
                                    {dirty ? <p>请先保存配置，再验证连接。</p> : null}
                                </div>
                            ) : null}
                        </section>
                        <section className="ai-provider-section" aria-label="生成参数">
                            <h3><SlidersHorizontal size={15} aria-hidden="true"/> 生成参数 <small>可选</small></h3>
                            <div className="settings-ai-form-grid">
                                <label>
                                    <span>最大输出 Token <small>max_tokens</small></span>
                                    <input aria-label="最大输出 Token" aria-describedby={`${generationHelpId}-max`}
                                           type="number"
                                           min={1} max={MAX_AI_TOKEN_LIMIT} step={1} value={draft.maxTokens}
                                           placeholder="例如 4096 或 8192"
                                           onChange={(event) => setDraft({...draft, maxTokens: event.target.value})}
                                    />
                                    <small
                                        id={`${generationHelpId}-max`}>留空使用模型默认。推理模型可能需要更高的上限，为正式回答留出空间。</small>
                                </label>
                                <label>
                                    <span>上下文窗口 <small>Context Window</small></span>
                                    <input aria-label="上下文窗口" aria-describedby={`${generationHelpId}-context`}
                                           type="number"
                                           min={1} max={MAX_AI_TOKEN_LIMIT} step={1} value={draft.contextWindow}
                                           placeholder="例如 32768 或 128000"
                                           onChange={(event) => setDraft({...draft, contextWindow: event.target.value})}
                                    />
                                    <small
                                        id={`${generationHelpId}-context`}>按模型的上下文上限填写，用于计算会话页的上下文占用率。</small>
                                </label>
                                <label>
                                    <span>温度 <small>Temperature</small></span>
                                    <input aria-label="温度" aria-describedby={`${generationHelpId}-temperature`}
                                           type="number" min={0} max={2} step={0.1} value={draft.temperature}
                                           placeholder="模型默认"
                                           onChange={(event) => setDraft({...draft, temperature: event.target.value})}
                                    />
                                    <small id={`${generationHelpId}-temperature`}>范围 0–2，留空使用模型默认。</small>
                                </label>
                                <label>
                                    <span>思考模式</span>
                                    <select aria-label="思考模式" aria-describedby={`${generationHelpId}-thinking`}
                                            value={draft.thinkingMode}
                                            onChange={(event) => setDraft({
                                                ...draft,
                                                thinkingMode: event.target.value as ProviderDraft['thinkingMode']
                                            })}
                                    >
                                        <option value="auto">跟随模型默认</option>
                                        <option value="enabled">开启思考</option>
                                        <option value="disabled">关闭思考</option>
                                    </select>
                                    <small id={`${generationHelpId}-thinking`}>显式开启或关闭适用于百炼官方接口中支持切换的
                                        Qwen 模型；其他接口跟随模型默认。</small>
                                </label>
                            </div>
                        </section>
                        <section className="ai-provider-section" aria-label="向量与重排序">
                            <div className="ai-provider-section-heading">
                                <h3><Layers3 size={15} aria-hidden="true"/> 向量与重排序 <small>可选</small></h3>
                                <p>配置向量模型后，新增文献会自动生成向量。</p>
                            </div>
                            <div className="settings-ai-form-grid">
                                <label>
                                    <span>Embedding 模型</span>
                                    <input aria-label="Embedding 模型" value={draft.embeddingModel} maxLength={200}
                                           placeholder="例如：text-embedding-v4"
                                           onChange={(event) => setDraft({
                                               ...draft,
                                               embeddingModel: event.target.value
                                           })}
                                    />
                                </label>
                                <label>
                                    <span>Embedding Base URL <small>可选</small></span>
                                    <input aria-label="Embedding Base URL" type="url" value={draft.embeddingBaseUrl}
                                           placeholder="留空复用聊天服务地址" spellCheck={false}
                                           onChange={(event) => setDraft({
                                               ...draft,
                                               embeddingBaseUrl: event.target.value
                                           })}
                                    />
                                </label>
                                <label>
                                    <span>Rerank 模型 <small>可选</small></span>
                                    <input aria-label="Rerank 模型" aria-describedby={`${rerankHelpId}-model`}
                                           value={draft.rerankModel} maxLength={200}
                                           placeholder="例如 BAAI/bge-reranker-v2-m3"
                                           onChange={(event) => setDraft({...draft, rerankModel: event.target.value})}
                                    />
                                    <small
                                        id={`${rerankHelpId}-model`}>候选片段均未加密时，文献问答会将问题和片段发给重排序服务。留空时沿用原检索排序。</small>
                                </label>
                                <label>
                                    <span>Rerank Base URL <small>可选</small></span>
                                    <input aria-label="Rerank Base URL" aria-describedby={`${rerankHelpId}-url`}
                                           type="url"
                                           value={draft.rerankBaseUrl} placeholder="留空复用聊天服务地址"
                                           spellCheck={false}
                                           onChange={(event) => setDraft({...draft, rerankBaseUrl: event.target.value})}
                                    />
                                    <small id={`${rerankHelpId}-url`}>支持填写完整的重排序接口地址，与当前厂商共用 API
                                        Key。</small>
                                </label>
                            </div>
                        </section>
                        {selected ? (
                            <footer className="ai-provider-footer">
                                <button type="button" className="settings-ai-danger"
                                        onClick={() => void runAction('remove', () => ai.removeProvider(selected.id), () => {
                                            selectDraft();
                                            setNotice('厂商配置已删除。');
                                        })}
                                >
                                    <Trash2 size={14} aria-hidden="true"/> 删除厂商
                                </button>
                            </footer>
                        ) : null}
                    </fieldset>
                </form>
            </div>

            <div className="ai-provider-privacy">
                <ShieldCheck size={16} aria-hidden="true"/>
                <p>AI 问答会将问题、相关论文摘录和文献信息发送给所选厂商。导入、索引和阅读可在本地完成。</p>
            </div>

            <form aria-label="知识库检索设置" onSubmit={(event) => {
                event.preventDefault();
                void runAction('knowledge', () => ai.saveKnowledgeSettings(knowledgeDraft.backend, knowledgeDraft.milvusUrl, milvusToken || undefined), () => {
                    setKnowledgeDraft(library.getView().snapshot.ai.knowledge!);
                    setMilvusToken('');
                    setNotice('知识库检索设置已保存。');
                });
            }}>
                <SettingsGroup title="知识库检索"
                               description="选择向量的存储和检索位置。向量生成仍使用所选厂商的向量模型。">
                    <fieldset className="settings-ai-block" disabled={disabled}>
                        <div className="settings-ai-backends" role="group" aria-label="向量检索位置">
                            <button type="button" className="settings-ai-backend"
                                    aria-pressed={knowledgeDraft.backend === 'local'}
                                    onClick={() => setKnowledgeDraft({...knowledgeDraft, backend: 'local'})}
                            >
                                <Database size={16} aria-hidden="true"/>
                                <strong>本地 SQLite</strong>
                                <small>向量持久保存在本机，由桌面应用检索。</small>
                            </button>
                            <button type="button" className="settings-ai-backend"
                                    aria-pressed={knowledgeDraft.backend === 'milvus'}
                                    onClick={() => setKnowledgeDraft({...knowledgeDraft, backend: 'milvus'})}
                            >
                                <Cloud size={16} aria-hidden="true"/>
                                <strong>云端 Milvus</strong>
                                <small>使用自有服务检索未加密文献的向量。</small>
                            </button>
                        </div>
                        {knowledgeDraft.backend === 'milvus' ? (
                            <>
                                <div className="settings-ai-form-grid">
                                    <label>
                                        <span>Milvus 服务地址</span>
                                        <input aria-label="Milvus 服务地址" type="url" required
                                               value={knowledgeDraft.milvusUrl}
                                               placeholder="https://your-milvus-endpoint" spellCheck={false}
                                               onChange={(event) => {
                                                   setKnowledgeDraft({
                                                       ...knowledgeDraft,
                                                       milvusUrl: event.target.value
                                                   });
                                                   setMilvusToken('');
                                               }}
                                        />
                                    </label>
                                    <label>
                                        <span>Milvus 访问令牌 <small>仅本次会话</small></span>
                                        <input aria-label="Milvus 访问令牌" type="password" autoComplete="off"
                                               value={milvusToken}
                                               placeholder={activity.milvusReady ? '留空保留当前地址的令牌' : '输入 Milvus / Zilliz 令牌'}
                                               onChange={(event) => setMilvusToken(event.target.value)}
                                        />
                                    </label>
                                </div>
                                <p>原文不会上传至
                                    Milvus。向量保存在按维度命名的持久集合中（smartreader_knowledge_&lt;维度&gt;），重复提问时复用。锁定或删除文献时会尝试清理云端向量。加密文献请使用本地检索，令牌重启后需重新输入。</p>
                            </>
                        ) : null}
                        <div className="settings-ai-actions">
                            <button type="submit">{busy === 'knowledge' ? '保存中…' : '保存检索设置'}</button>
                        </div>
                        {renderFeedback('knowledge')}
                    </fieldset>
                </SettingsGroup>
            </form>

            <SettingsGroup title="自动化">
                <SettingsRow
                    title="导入后自动 AI 补全与分类"
                    description={activeReady
                        ? `使用当前厂商 ${active?.name}，在本地索引后补全文献信息并按五个维度归类。`
                        : activeLocked ? '请先输入密码解锁当前厂商的密钥。' : '请先配置当前 AI 厂商和模型。'}
                >
                    <SettingsSwitch aria-label="导入后自动 AI 补全与分类" checked={settings.autoEnrich}
                                    disabled={disabled || (!activeReady && !settings.autoEnrich)}
                                    onChange={(event) => {
                                        const {checked} = event.target;
                                        void runAction('automatic', () => ai.setAutoEnrich(checked), () => setNotice('自动补全设置已保存。'));
                                    }}
                    />
                </SettingsRow>
                {feedbackArea === 'automatic' && (notice || error) ? <div
                    className="settings-ai-block settings-ai-subsection">{renderFeedback('automatic')}</div> : null}
            </SettingsGroup>
        </section>
    );
}
