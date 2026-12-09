import {
    ArrowDownLeft,
    ArrowUp,
    BookOpen,
    BookOpenText,
    ChevronDown,
    FileText,
    FlaskConical,
    Layers3,
    LoaderCircle,
    LockKeyhole,
    RotateCcw,
    Settings,
    Sparkles,
    Square,
    TriangleAlert
} from 'lucide-react';
import {
    type FormEvent,
    Fragment,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore
} from 'react';
import {AiMessageFooter} from '../ai/AiMessageFooter';
import {formatTokenCount} from '../ai/AiTokenUsage';
import {createThinkingTimer, ThinkingBlock} from '../ai/ThinkingBlock';
import type {AiService, ReaderAiAnswer} from '../ai/aiService';
import type {AiTokenUsage} from '../ai/openAiClient';
import {isProviderLocked, resolveReaderProvider} from '../ai/readerProviderSelection';
import type {ReaderAiScope} from '../ai/readerSources';
import {useLibraryView} from '../app/ResearchContext';
import type {DocumentSession} from '../documents/documentModels';
import {type AiProviderProfile, providerModels} from '../library/libraryModels';
import {errorMessage, type LibraryService} from '../library/libraryService';
import {ReaderDrawer} from './ReaderDrawer';
import './readerAiDrawer.css';

export type ReaderAiTurn = { question: string; context: string; answer: ReaderAiAnswer };
type PendingReaderAiTurn = ReaderAiTurn & { thinkingStartedAt?: number };

type ReaderAiDrawerProps = {
    ai: AiService;
    library: LibraryService;
    session: DocumentSession;
    turns: readonly ReaderAiTurn[];
    readPageText(page: number): Promise<string>;
    onAddTurn(turn: ReaderAiTurn): void;
    onClear(): void;
    onJumpToPage(page: number): void;
    onOpenSettings(): void;
    onOpenUsage?(): void;
    onClose(): void;
};

const starterQuestions = [
    {label: '总结当前页', question: '请概括当前页的主要内容。', scope: 'page', icon: FileText},
    {
        label: '提炼核心方法与结论',
        question: '请提炼这份文档的核心方法、主要结论及其依据。',
        scope: 'document',
        icon: FlaskConical
    },
    {
        label: '解释当前页术语或公式',
        question: '请解释当前页的关键术语或公式，并说明它们在文中的作用。',
        scope: 'page',
        icon: BookOpenText
    },
    {label: '梳理全文要点', question: '这份文档主要讲了什么？请梳理核心观点。', scope: 'document', icon: Layers3},
] as const;

export function ReaderAiDrawer({
                                   ai,
                                   library,
                                   session,
                                   turns,
                                   readPageText,
                                   onAddTurn,
                                   onClear,
                                   onJumpToPage,
                                   onOpenSettings,
                                   onOpenUsage,
                                   onClose,
                               }: ReaderAiDrawerProps) {
    const libraryView = useLibraryView(library);
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const settings = libraryView.snapshot.ai;
    const [selection, setSelection] = useState<{ providerId: string; model: string } | null>(null);
    const current = resolveReaderProvider(settings, activity.keyProviderIds, activity.conversationSelection, selection);
    const [attempt, setAttempt] = useState(0);
    const [load, setLoad] = useState({loading: !libraryView.loaded, error: null as string | null});
    const loadError = load.loading ? null : libraryView.error ?? load.error;
    const loading = !loadError && (!libraryView.loaded || load.loading);
    const pdfReady = session.status === 'ready' && Boolean(session.totalPages);
    const canAsk = Boolean(current?.ready && pdfReady && !loading && !loadError);
    const [scope, setScope] = useState<ReaderAiScope>('page');
    const [draft, setDraft] = useState('');
    const [pending, setPending] = useState<PendingReaderAiTurn | null>(null);
    const [error, setError] = useState<string | null>(null);
    const request = useRef<AbortController | null>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const transcript = useRef<HTMLDivElement>(null);
    const followAnswer = useRef(true);

    useEffect(() => {
        let mounted = true;
        setLoad({loading: !library.getView().loaded, error: null});
        void (async () => {
            try {
                await library.initialize();
                if (mounted) setLoad({loading: false, error: null});
            } catch (failure) {
                if (mounted) setLoad({loading: false, error: errorMessage(failure)});
            }
        })();
        return () => {
            mounted = false;
        };
    }, [library, attempt]);

    useLayoutEffect(() => {
        setDraft('');
        setPending(null);
        setError(null);
        followAnswer.current = true;
        return () => {
            const controller = request.current;
            request.current = null;
            controller?.abort();
        };
    }, [ai, library, session.id]);
    useLayoutEffect(() => {
        if (canAsk && !input.current?.closest('#reader-ai')?.contains(document.activeElement)) {
            input.current?.focus({preventScroll: true});
        }
    }, [canAsk, session.id]);
    useLayoutEffect(() => {
        const textarea = input.current;
        if (!textarea) return;
        textarea.style.height = '0px';
        textarea.style.height = `${textarea.scrollHeight}px`;
    }, [draft]);
    useLayoutEffect(() => {
        const viewport = transcript.current;
        if (viewport && followAnswer.current) viewport.scrollTop = viewport.scrollHeight;
    }, [turns, pending]);

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const question = draft.trim();
        if (!current || !canAsk || !session.totalPages || request.current || !question) return;

        const controller = new AbortController();
        request.current = controller;
        const {signal} = controller;
        const isCurrent = () => request.current === controller && !signal.aborted;
        const thinking = createThinkingTimer();
        let reasoning = '';
        let usage: AiTokenUsage | undefined;
        const {provider, model} = current;
        const providerName = provider.name;
        const context = scope === 'page' ? `第 ${session.page} 页` : '全文';
        followAnswer.current = true;
        setError(null);
        setPending({question, context, answer: {text: '', sources: [], providerName, model}});
        setDraft('');
        try {
            const answer = await ai.askAboutDocument(question, {
                title: session.title,
                paperId: session.source.kind === 'library' ? session.source.paperId : undefined,
                providerId: provider.id, model,
                scope, currentPage: session.page, pageCount: session.totalPages, readPageText, signal,
                history: turns.slice(-10).flatMap(({question: previousQuestion, answer}) => [
                    {role: 'user', content: previousQuestion}, {role: 'assistant', content: answer.text},
                ]),
                onDelta: (text) => {
                    if (!isCurrent() || !text) return;
                    if (text.trim()) thinking.finish();
                    const duration = thinking.durationMs;
                    setPending((current) => current && {
                        ...current,
                        answer: {...current.answer, text: current.answer.text + text, thinkingDurationMs: duration},
                    });
                },
                onReasoning: (chunk) => {
                    if (!isCurrent() || !chunk) return;
                    thinking.start();
                    reasoning += chunk;
                    const receivedReasoning = reasoning;
                    setPending((current) => current && {
                        ...current,
                        thinkingStartedAt: thinking.startedAt,
                        answer: {...current.answer, reasoning: receivedReasoning},
                    });
                },
                onUsage: (nextUsage) => {
                    if (!isCurrent()) return;
                    usage = nextUsage;
                    setPending((current) => current && {...current, answer: {...current.answer, usage: nextUsage}});
                },
            });
            if (isCurrent()) {
                onAddTurn({
                    question,
                    context,
                    answer: {
                        ...answer,
                        providerName: answer.providerName ?? providerName,
                        model: answer.model ?? model,
                        reasoning: answer.reasoning ?? (reasoning || undefined),
                        usage: answer.usage ?? usage,
                        // Only a visible streamed answer completes the local timer. Non-streaming replies carry no local duration.
                        thinkingDurationMs: answer.thinkingDurationMs ?? thinking.durationMs,
                    },
                });
            }
        } catch (failure) {
            if (isCurrent()) {
                setError(errorMessage(failure));
                setDraft(question);
            }
        } finally {
            if (request.current === controller) {
                request.current = null;
                if (!signal.aborted) setPending(null);
            }
        }
    }

    function stopAnswer() {
        const controller = request.current;
        request.current = null;
        controller?.abort();
        if (pending) setDraft(pending.question);
        setPending(null);
        input.current?.focus({preventScroll: true});
    }

    const transcriptTurns = pending ? [...turns, pending] : turns;
    const usages = turns.flatMap(({answer}) => answer.usage ? [answer.usage] : []);
    const totalTokens = usages.reduce((sum, usage) => sum + usage.totalTokens, 0);
    const estimatedTokens = usages.some((usage) => usage.estimated);
    const tokenLabel = `本次对话合计 ${estimatedTokens ? '约 ' : ''}${totalTokens.toLocaleString('zh-CN')} Token`;

    return (
        <ReaderDrawer id="reader-ai" title="AI 阅读助手" icon={<Sparkles size={16} aria-hidden="true"/>}
                      onClose={onClose}
                      headerActions={<>
                          <button type="button" className="toolbar-icon-button" onClick={() => {
                              onClear();
                              setError(null);
                              setDraft('');
                              input.current?.focus();
                          }}
                                  disabled={Boolean(pending) || turns.length === 0} aria-label="清空阅读对话"
                                  title="清空阅读对话"><RotateCcw size={15} aria-hidden="true"/></button>
                          <button type="button" className="toolbar-icon-button" onClick={onOpenSettings}
                                  aria-label="AI 设置" title="AI 设置">
                              <Settings size={15} aria-hidden="true"/>
                          </button>
                      </>}>
            <div className="reader-ai-context">
                <div className="reader-ai-document">
                    <FileText size={16} aria-hidden="true"/>
                    <span className="reader-ai-document-title" title={session.title}>{session.title}</span>
                    {session.totalPages ? <span className="reader-ai-page"
                                                aria-label={`第 ${session.page} 页，共 ${session.totalPages} 页`}>
            P.{session.page}/{session.totalPages}
          </span> : null}
                </div>
                {!loading && !loadError && current ? <div className="reader-ai-model-row">
                    <ReaderAiModelPicker selected={current} providers={settings.providers}
                                         keyProviderIds={activity.keyProviderIds}
                                         disabled={pending !== null} onSelect={(value) => {
                        setSelection(value);
                        setError(null);
                    }}/>
                    {usages.length > 0 ? <span className="reader-ai-total" title={tokenLabel} aria-label={tokenLabel}>
            {onOpenUsage ?
                <button type="button" className="ai-usage-link" onClick={onOpenUsage} aria-label="查看 AI 用量与可观测">
                    {estimatedTokens ? '~' : ''}{formatTokenCount(totalTokens)} Token
                </button> : <>{estimatedTokens ? '~' : ''}{formatTokenCount(totalTokens)} Token</>}
          </span> : null}
                </div> : null}
            </div>
            <div className="reader-ai-transcript" aria-label="阅读对话记录" ref={transcript} onScroll={(event) => {
                const viewport = event.currentTarget;
                followAnswer.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 48;
            }}>
                {loadError ? <div className="reader-ai-state reader-ai-state-error">
                    <TriangleAlert size={17} aria-hidden="true"/>
                    <div><strong>无法加载 AI 设置</strong><p role="alert">{loadError}</p>
                        <button type="button" onClick={() => {
                            setLoad({loading: true, error: null});
                            setAttempt((value) => value + 1);
                        }}>重试加载
                        </button>
                    </div>
                </div> : loading ? <div className="reader-ai-state" role="status">
                    <LoaderCircle size={16} className="ai-thinking-spinner" aria-hidden="true"/>正在加载 AI 设置…
                </div> : !current ? <div className="reader-ai-state">
                    <Settings size={17} aria-hidden="true"/>
                    <div><strong>还没有 AI 厂商</strong><p>配置厂商后，就可以针对这份 PDF 提问。</p>
                        <button type="button" onClick={onOpenSettings}>前往 AI 设置添加厂商</button>
                    </div>
                </div> : !current.ready ? (
                    <ReaderAiUnlock key={current.provider.id} ai={ai} provider={current.provider}
                                    onOpenSettings={onOpenSettings}/>
                ) : !pdfReady ? <div className="reader-ai-state" role="status">
                    <FileText size={17}
                              aria-hidden="true"/>{session.status === 'error' ? 'PDF 加载失败，请重新打开文档。' : '等待 PDF 加载完成。'}
                </div> : null}
                {transcriptTurns.map(({question, context, answer}, index) => {
                    const streaming = pending !== null && index === turns.length;
                    const hasAnswer = Boolean(answer.text.trim());
                    const modelLabel = answer.model ?? answer.providerName;
                    return (
                        <article className="reader-ai-turn" key={index}>
                            <div className="reader-ai-question"><small>{context}</small>
                                <div>{question}</div>
                            </div>
                            {modelLabel ?
                                <div className="ai-message-meta" title={answer.providerName}>{modelLabel} · PDF
                                    摘录</div> : null}
                            <ThinkingBlock reasoning={answer.reasoning ?? ''} isThinking={streaming && !hasAnswer}
                                           thinkingStartedAt={streaming ? pending?.thinkingStartedAt : undefined}
                                           thinkingDurationMs={answer.thinkingDurationMs}/>
                            {hasAnswer ? (
                                <div className="reader-ai-answer">
                                    {answer.text.split(/\r?\n(?:[\t ]*\r?\n)+/).map((paragraph, paragraphIndex) => (
                                        <p key={paragraphIndex}>{paragraph.split(/(\[S\d+\])/g).map((part, partIndex) => {
                                            const source = answer.sources.find(({label}) => `[${label}]` === part);
                                            return source ?
                                                <button key={partIndex} type="button" className="reader-ai-citation"
                                                        aria-label={`${source.label} 第 ${source.page} 页`}
                                                        title={`跳到第 ${source.page} 页`}
                                                        onClick={() => onJumpToPage(source.page)}>{source.label} ·
                                                    P.{source.page}</button> :
                                                <Fragment key={partIndex}>{part}</Fragment>;
                                        })}</p>
                                    ))}
                                </div>
                            ) : streaming && !answer.reasoning ? <div className="reader-ai-waiting" role="status">
                                <LoaderCircle size={14} className="ai-thinking-spinner" aria-hidden="true"/>正在读取文档并生成回答…
                            </div> : null}
                            {answer.sources.length > 0 ? (
                                <div className="reader-ai-sources" aria-label="参考页">
                                    {answer.sources.map(({label, page, excerpt}) => <button key={label} type="button"
                                                                                            title={excerpt}
                                                                                            onClick={() => onJumpToPage(page)}>
                                        <BookOpen size={12} aria-hidden="true"/>第 {page} 页</button>)}
                                </div>
                            ) : null}
                            <AiMessageFooter text={answer.text} usage={answer.usage} streaming={streaming} compact/>
                        </article>
                    );
                })}
                {turns.length === 0 && !pending && canAsk ? <div className="reader-ai-empty">
                    <div className="reader-ai-empty-icon"><Sparkles size={21} aria-hidden="true"/></div>
                    <h3>向这份 PDF 提问</h3>
                    <p>从当前页开始，或在全文中查找答案。</p>
                    <div className="reader-ai-starters">{starterQuestions.map(({
                                                                                   label,
                                                                                   question,
                                                                                   scope,
                                                                                   icon: Icon
                                                                               }) => (
                        <button key={label} type="button" aria-label={label} onClick={() => {
                            setScope(scope);
                            setDraft(question);
                            input.current?.focus();
                        }}>
                            <Icon size={16} aria-hidden="true"/>
                            <span>{label}<small>{scope === 'page' ? '当前页' : '全文'}</small></span>
                            <ArrowDownLeft size={13} aria-hidden="true" className="reader-ai-starter-arrow"/>
                        </button>
                    ))}</div>
                </div> : null}
            </div>
            <form className="reader-ai-composer" onSubmit={(event) => void submit(event)}>
                {error ? <p role="alert" className="settings-error">{error}</p> : null}
                <div className="reader-ai-input">
          <textarea ref={input} aria-label="阅读问题" placeholder="输入问题，或追问上一个回答…" rows={2} maxLength={4000}
                    value={draft} disabled={!canAsk} readOnly={Boolean(pending)}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                            event.preventDefault();
                            event.currentTarget.form?.requestSubmit();
                        }
                    }}/>
                    <div className="reader-ai-input-actions">
                        <div className="reader-ai-scope" role="group" aria-label="提问范围">
                            <button type="button" aria-pressed={scope === 'page'} disabled={Boolean(pending)}
                                    onClick={() => setScope('page')}>当前页 · P.{session.page}</button>
                            <button type="button" aria-pressed={scope === 'document'} disabled={Boolean(pending)}
                                    onClick={() => setScope('document')}>全文
                            </button>
                        </div>
                        {pending ?
                            <button type="button" className="reader-ai-stop" aria-label="停止回答" title="停止回答"
                                    onClick={stopAnswer}><Square size={13} aria-hidden="true" fill="currentColor"/>
                            </button>
                            : <button type="submit" className="primary-action reader-ai-send" aria-label="发送问题"
                                      title="发送问题"
                                      disabled={!canAsk || !draft.trim()}><ArrowUp size={17} aria-hidden="true"/>
                            </button>}
                    </div>
                </div>
                {current?.ready && !loading && !loadError ? <small className="reader-ai-provider">
                    所选范围的摘录将发送给 {current.provider.name}。
                </small> : null}
            </form>
        </ReaderDrawer>
    );
}

function ReaderAiModelPicker({selected, providers, keyProviderIds, disabled, onSelect}: {
    selected: { provider: AiProviderProfile; model: string; ready: boolean };
    providers: AiProviderProfile[];
    keyProviderIds: readonly string[];
    disabled: boolean;
    onSelect(selection: { providerId: string; model: string }): void;
}) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const container = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const {provider, model, ready} = selected;
    const models = providerModels(provider);
    const canSwitch = providers.length > 1 || models.length > 1;
    const status = !ready ? '密钥待解锁' : keyProviderIds.includes(provider.id) ? '密钥就绪' : '无鉴权直连';
    const showOptions = canSwitch && open && !disabled;

    useEffect(() => {
        if (!showOptions) return;

        function closeOutside(event: PointerEvent) {
            if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
        }

        document.addEventListener('pointerdown', closeOutside);
        return () => document.removeEventListener('pointerdown', closeOutside);
    }, [showOptions]);

    const badge = <>
        <span className="reader-ai-model-dot" data-ready={ready} aria-hidden="true"/>
        <span className="reader-ai-model-label">{provider.name} · {model}</span>
        <span className="reader-ai-model-status">{status}</span>
    </>;

    if (!canSwitch) return <span className="reader-ai-model-pill" title={`${provider.name} · ${model} · ${status}`}>
    {badge}
  </span>;

    return <div ref={container} className="reader-ai-model-picker" onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !showOptions || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
    }}>
        <button ref={trigger} type="button" className="reader-ai-model-pill" aria-expanded={showOptions}
                aria-controls={id}
                aria-label={`切换阅读模型，${provider.name} · ${model}，${status}`}
                title={`${provider.name} · ${model} · ${status}`}
                disabled={disabled} onClick={() => setOpen((value) => !value)}>
            {badge}<ChevronDown size={13} aria-hidden="true"/>
        </button>
        <div id={id} className="reader-ai-model-options" role="group" aria-label="阅读模型设置" hidden={!showOptions}>
            <label>厂商
                <select aria-label="阅读厂商" value={provider.id} disabled={providers.length < 2} onChange={(event) => {
                    const next = providers.find(({id}) => id === event.target.value);
                    const defaultModel = next && (next.model.trim() || providerModels(next)[0]);
                    if (next && defaultModel) onSelect({providerId: next.id, model: defaultModel});
                }}>
                    {providers.map((item) => {
                        const hint = isProviderLocked(item, keyProviderIds) ? ' · 待解锁'
                            : keyProviderIds.includes(item.id) ? '' : ' · 无鉴权直连';
                        return <option key={item.id} value={item.id}>{item.name}{hint}</option>;
                    })}
                </select>
            </label>
            <label>模型
                <select aria-label="阅读模型" value={model} disabled={models.length < 2} onChange={(event) => {
                    onSelect({providerId: provider.id, model: event.target.value});
                    setOpen(false);
                    trigger.current?.focus();
                }}>{models.map((item) => <option key={item} value={item}>{item}</option>)}</select>
            </label>
            <p>{status} · 仅用于此阅读侧栏</p>
        </div>
    </div>;
}

function ReaderAiUnlock({ai, provider, onOpenSettings}: {
    ai: AiService;
    provider: AiProviderProfile;
    onOpenSettings(): void
}) {
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const currentAttempt = useRef<object | null>(null);

    useLayoutEffect(() => () => {
        currentAttempt.current = null;
    }, []);

    async function unlock(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!password || currentAttempt.current) return;
        const attempt = {};
        currentAttempt.current = attempt;
        const inputPassword = password;
        setPassword('');
        setBusy(true);
        setError(null);
        try {
            await ai.unlockSavedKey(provider.id, inputPassword);
        } catch (failure) {
            if (currentAttempt.current === attempt) setError(errorMessage(failure));
        } finally {
            if (currentAttempt.current === attempt) {
                currentAttempt.current = null;
                setBusy(false);
            }
        }
    }

    return <div className="reader-ai-state reader-ai-state-warning">
        <LockKeyhole size={17} aria-hidden="true"/>
        <div><strong>解锁「{provider.name}」的密钥</strong><p>输入保存此密钥时设置的密码。</p>
            <form className="reader-ai-unlock" onSubmit={(event) => void unlock(event)}>
                <input type="password" autoComplete="off" aria-label="密钥密码" placeholder="密钥密码" value={password}
                       disabled={busy}
                       onChange={(event) => {
                           setPassword(event.target.value);
                           setError(null);
                       }}/>
                <button type="submit" disabled={busy || !password}>{busy ? '解锁中…' : '解锁密钥'}</button>
            </form>
            {error ? <p className="settings-error" role="alert">{error}</p> : null}
            <button type="button" className="reader-ai-settings-link" onClick={onOpenSettings}>打开 AI 设置</button>
        </div>
    </div>;
}
