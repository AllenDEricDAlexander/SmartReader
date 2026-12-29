import {Bubble, Prompts, Welcome, XProvider} from '@ant-design/x';
import {theme as antTheme, type ThemeConfig} from 'antd';
import {
    ArrowDown,
    BookOpen,
    ChevronRight,
    ChevronUp,
    Network,
    PanelLeft,
    Plus,
    Send,
    Settings,
    ShieldCheck,
    Sparkles,
    Square,
    Trash2,
    X
} from 'lucide-react';
import {type FormEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {errorMessage, type LibraryService} from '../library/libraryService';
import {type AiRagMode, type Paper, providerModels} from '../library/libraryModels';
import {BookList} from '../components/book-list/BookList';
import {paperBookItem} from '../components/book-list/bookListAdapters';
import type {ReaderTheme} from '../preferences/preferencesModels';
import type {AiChatMessage, AiChatTurn, AiRetrieval, AiService, AiSource} from './aiService';
import {AiConversationHistory} from './AiConversationHistory';
import {AiMessageFooter} from './AiMessageFooter';
import {formatTokenCount} from './AiTokenUsage';
import {HypergraphPanel, HypergraphReasoning} from './HypergraphPanel';
import {createThinkingTimer, ThinkingBlock} from './ThinkingBlock';
import type {AiTokenUsage} from './openAiClient';
import {isProviderReady} from './readerProviderSelection';
import './aiWorkspace.css';

type AiAssistantProps = {
    library: LibraryService;
    ai: AiService;
    onOpenPaper(id: string, page?: number): void | Promise<void>;
    onOpenSettings?(): void;
    onOpenUsage?(): void;
    onAddPdfs?(): Promise<string[]>;
    initialPaperId?: string;
    theme?: ReaderTheme;
};

const maxQuestionLength = 4000;

type ChatState = {
    messages: AiChatMessage[];
    epoch: number;
    thinkingStartedAt?: number;
};

const questionPrompts = {
    library: ['总结所选文献的主要结论', '比较这些文献的研究方法'],
    direct: ['帮我梳理这个研究问题', '解释一个研究概念'],
};

const assistantThemeTokens: Record<ReaderTheme, NonNullable<ThemeConfig['token']>> = {
    light: {
        colorPrimary: '#2f54eb',
        colorText: '#0f172a',
        colorTextSecondary: '#53637a',
        colorBgBase: '#f5f6f8',
        colorBgContainer: '#ffffff',
        colorBgElevated: '#ffffff',
        colorBorder: 'rgba(15, 23, 42, 0.08)',
        borderRadius: 8,
        fontFamily: 'inherit',
    },
    dark: {
        colorPrimary: '#2563d9',
        colorText: '#e2e8f0',
        colorTextSecondary: '#acb9cc',
        colorBgBase: '#0f172a',
        colorBgContainer: '#172033',
        colorBgElevated: '#1e293b',
        colorBorder: 'rgba(148, 163, 184, 0.14)',
        borderRadius: 8,
        fontFamily: 'inherit',
    },
    'eye-care': {
        colorPrimary: '#276641',
        colorText: '#1c3523',
        colorTextSecondary: '#345640',
        colorBgBase: '#C7EDCC',
        colorBgContainer: '#d4f2d8',
        colorBgElevated: '#dcf5df',
        colorBorder: 'rgba(32, 68, 39, 0.14)',
        borderRadius: 8,
        fontFamily: 'inherit',
    },
};

function useAssistantTheme(theme: ReaderTheme | undefined): ThemeConfig {
    const resolved = theme ?? 'light';
    return useMemo(() => ({
        algorithm: resolved === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
        token: assistantThemeTokens[resolved],
    }), [resolved]);
}

const retrievalLabels: Record<AiRetrieval, string> = {
    'milvus-vector': 'Milvus 向量检索',
    'local-vector': '本地向量检索',
    'local-hybrid': '本地混合检索',
    'local-hypergraph': '本地超图检索',
    bm25: '本地 BM25 检索',
    fulltext: '本地全文检索',
    none: '未检索文献',
};

export function AiAssistant(props: AiAssistantProps) {
    const {ai} = props;
    const theme = useAssistantTheme(props.theme);
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const [contentBusy, setContentBusy] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const historyId = useId();
    const historyToggle = useRef<HTMLButtonElement>(null);

    function closeHistory() {
        setHistoryOpen(false);
        historyToggle.current?.focus({preventScroll: true});
    }

    const historyControl = <button className="ai-history-toggle" type="button" ref={historyToggle}
                                   aria-controls={historyId} aria-expanded={historyOpen}
                                   onClick={() => setHistoryOpen(!historyOpen)}>
        <PanelLeft size={15} aria-hidden="true"/>历史会话
    </button>;
    const paperRequest = useRef<{ paperId?: string; conversationId?: string } | null>(null);
    useEffect(() => {
        void ai.loadAssistantSession().catch(() => undefined);
    }, [ai]);
    const disabled = contentBusy || Boolean(activity.asking || activity.conversationBusy || !activity.sessionLoaded);
    let content;
    if (!activity.sessionLoaded || activity.sessionLocked || activity.conversationSwitching) {
        content = <section className="ai-assistant" aria-label="恢复 AI 对话">
            <header className="ai-assistant-header">{historyControl}<h1>AI 研究助手</h1></header>
            <div className="ai-assistant-body">
                {activity.sessionError ? <>
                    <p className="settings-error" role="alert">{activity.sessionError}</p>
                    <button type="button"
                            onClick={() => void ai.loadAssistantSession().catch(() => undefined)}>重试恢复对话
                    </button>
                </> : <p role="status">{activity.conversationBusy ? '正在切换会话…' : activity.sessionLocked
                    ? '已保存的对话涉及加密文献，请先在文献库解锁相关文件夹，聊天记录和上下文随后恢复。'
                    : '正在恢复本地聊天记录…'}</p>}
            </div>
        </section>;
    } else {
        // A history selection restores its own file scope rather than repeating an earlier incoming paper request.
        if (!paperRequest.current || paperRequest.current.paperId !== props.initialPaperId) {
            paperRequest.current = {paperId: props.initialPaperId, conversationId: activity.activeConversationId};
        }
        content = <AiAssistantContent {...props} key={activity.activeConversationId} onBusyChange={setContentBusy}
                                      historyControl={historyControl}
                                      initialPaperId={paperRequest.current.conversationId === activity.activeConversationId ? props.initialPaperId : undefined}/>;
    }
    return <XProvider theme={theme}>
        <div className="ai-conversation-workspace" onKeyDown={(event) => {
            if (event.key === 'Escape' && historyOpen && !event.defaultPrevented) {
                event.preventDefault();
                event.stopPropagation();
                closeHistory();
            }
        }}>
            {historyOpen ? <div className="ai-history-backdrop" aria-hidden="true" onClick={closeHistory}/> : null}
            <AiConversationHistory ai={ai} disabled={disabled} open={historyOpen} onClose={closeHistory}
                                   panelId={historyId}/>
            {content}
        </div>
    </XProvider>;
}

function AiAssistantContent({
                                library,
                                ai,
                                onOpenPaper,
                                onOpenSettings,
                                onOpenUsage,
                                onAddPdfs,
                                initialPaperId,
                                onBusyChange,
                                historyControl
                            }: AiAssistantProps & {
    onBusyChange(busy: boolean): void;
    historyControl: React.ReactNode
}) {
    const libraryView = useSyncExternalStore(library.subscribe, library.getView);
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const session = ai.getAssistantSession();
    const newPaperScope = Boolean(initialPaperId && initialPaperId !== session?.initialPaperId);
    const [scope, setScope] = useState<'all' | 'selected'>(newPaperScope ? 'selected' : session?.scope ?? 'all');
    const [selectedPaperIds, setSelectedPaperIds] = useState<string[]>(newPaperScope && initialPaperId ? [initialPaperId] : session?.selectedPaperIds ?? []);
    const [fileQuery, setFileQuery] = useState(session?.fileQuery ?? '');
    const [addingFiles, setAddingFiles] = useState(false);
    const [changingKnowledge, setChangingKnowledge] = useState(false);
    const [buildingIndex, setBuildingIndex] = useState(false);
    const ownsBuild = useRef<string[] | null>(null);
    const initialSelection = useRef({library, id: initialPaperId ?? session?.initialPaperId});
    const [draft, setDraft] = useState({text: session?.draft ?? '', epoch: activity.answerEpoch});
    const [chat, setChat] = useState<ChatState>({messages: session?.messages ?? [], epoch: activity.answerEpoch});
    const [mode, setMode] = useState<'library' | 'direct' | null>(newPaperScope ? 'library' : session?.mode ?? null);
    const [ragMode, setRagMode] = useState<AiRagMode>(session?.ragMode ?? 'hybrid');
    const [pending, setPending] = useState(false);
    const [switching, setSwitching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [showLatest, setShowLatest] = useState(false);
    const [knowledgeOpen, setKnowledgeOpen] = useState(false);
    const [knowledgePane, setKnowledgePane] = useState<'files' | 'graph'>('files');
    const nextMessageId = useRef((session?.messages.at(-1)?.id ?? 0) + 1);
    const requestGeneration = useRef(0);
    const ownsRequest = useRef(false);
    const mounted = useRef(true);
    const transcriptViewport = useRef<HTMLElement | null>(null);
    const questionInput = useRef<HTMLTextAreaElement>(null);
    const knowledgeTrigger = useRef<HTMLElement>(null);
    const followingTranscript = useRef(true);
    const selection = activity.conversationSelection;
    const selectedProviderId = selection ? selection.providerId : libraryView.snapshot.ai.activeProviderId;
    const profile = libraryView.snapshot.ai.providers.find((item) => item.id === selectedProviderId);
    const selectedModel = selection?.model ?? profile?.model ?? '';
    const modelAvailable = Boolean(profile && providerModels(profile).includes(selectedModel));
    const provider = profile ? {...profile, model: selectedModel} : undefined;
    const selectionUnavailable = Boolean(selectedProviderId && (!profile || !modelAvailable));
    const configured = Boolean(provider && modelAvailable && isProviderReady(provider, activity.keyProviderIds));
    const graphBuilding = Boolean(activity.hypergraphBuilding);
    const busy = pending || activity.asking || activity.conversationBusy || addingFiles || buildingIndex || switching || changingKnowledge || graphBuilding;
    useEffect(() => {
        onBusyChange(busy);
        return () => onBusyChange(false);
    }, [busy, onBusyChange]);
    const milvusConfigured = libraryView.snapshot.ai.knowledge?.backend === 'milvus';
    const cloudKnowledge = milvusConfigured && ragMode === 'hybrid';
    const encryptedIds = new Set(libraryView.snapshot.papers.filter((paper) => paper.kind === 'encrypted').map((paper) => paper.id));
    const knowledgePapers = libraryView.papers.filter((paper) => !paper.knowledgeExcluded);
    const removedPapers = libraryView.papers.filter((paper) => paper.knowledgeExcluded);
    const usablePapers = knowledgePapers.filter((paper) => hasKnowledgeText(paper) && (!cloudKnowledge || !encryptedIds.has(paper.id)));
    const vectorConfigured = Boolean(provider?.embeddingModel && configured);
    const canBuildIndex = !(milvusConfigured && ragMode === 'hypergraph') && (cloudKnowledge
        ? vectorConfigured && Boolean(activity.milvusReady)
        : !provider?.embeddingModel || vectorConfigured);
    const indexLabel = cloudKnowledge ? '向量索引' : provider?.embeddingModel ? '混合索引' : '全文索引';
    const knowledgeLabel = cloudKnowledge ? '向量检索' : provider?.embeddingModel ? '混合检索' : 'BM25 检索';
    const selectedIds = selectedPaperIds.filter((id) => usablePapers.some((paper) => paper.id === id));
    const scopedPaperIds = scope === 'all' ? usablePapers.map((paper) => paper.id) : selectedIds;
    const scopedCount = scopedPaperIds.length;
    const graphPaperIds = scopedPaperIds.filter((id) => !encryptedIds.has(id));
    const graphConfiguration = JSON.stringify([
        ragMode, profile?.id, selectedModel, profile?.baseUrl, profile?.embeddingModel, profile?.embeddingBaseUrl,
        profile?.maxTokens, profile?.contextWindow, profile?.temperature, profile?.thinkingMode,
        graphPaperIds.map((id) => library.getPaper(id)?.updatedAt),
    ]);
    // Without a usable knowledge base the assistant still answers, as a plain
    // model conversation, so a configured provider is never unusable.
    const grounding = mode ?? (usablePapers.length ? 'library' : 'direct');
    const contextKey = grounding === 'direct' ? 'direct' : JSON.stringify([...scopedPaperIds].sort());
    const questionReady = configured
        && (grounding === 'direct' || (scopedCount > 0 && (!cloudKnowledge || (vectorConfigured && activity.milvusReady))));
    const matchingPapers = knowledgePapers.filter((paper) =>
        `${paper.metadata.title} ${paper.fileName}`.toLocaleLowerCase().includes(fileQuery.trim().toLocaleLowerCase()));
    const messages = useMemo(
        () => (chat.epoch === activity.answerEpoch ? chat.messages : []),
        [chat, activity.answerEpoch],
    );
    const visibleDraft = draft.epoch === activity.answerEpoch ? draft.text : '';

    useEffect(() => {
        if (grounding === 'library' && scope === 'selected' && !scopedCount) {
            setKnowledgePane('files');
            setKnowledgeOpen(true);
        }
    }, [grounding, scope, scopedCount]);

    useEffect(() => {
        ai.saveAssistantSession({
            epoch: activity.answerEpoch, draft: visibleDraft, scope, selectedPaperIds, fileQuery, mode, ragMode,
            initialPaperId: initialSelection.current.id,
            // Keep completed turns when navigating away or restarting during a response.
            messages: messages.filter((message, index) => !message.streaming && !messages[index + 1]?.streaming),
        });
    }, [ai, activity.answerEpoch, visibleDraft, scope, selectedPaperIds, fileQuery, mode, ragMode, messages, initialPaperId]);

    useEffect(() => {
        mounted.current = true;
        void library.initialize().catch((failure: unknown) => {
            if (mounted.current) setError(errorMessage(failure));
        });
        const stopLocked = library.onLocked((ids) => {
            if (ai.getAssistantSession()) return;
            requestGeneration.current += 1;
            ownsRequest.current = false;
            setChat({messages: [], epoch: ai.getView().answerEpoch});
            setDraft({text: '', epoch: ai.getView().answerEpoch});
            setSelectedPaperIds((selected) => selected.filter((id) => !ids.includes(id)));
            setRagMode('hybrid');
            setPending(false);
            setBuildingIndex(false);
            ownsBuild.current = null;
            setError(null);
            setNotice('文献访问状态已变化，对话和回答已清除。');
        });
        return () => {
            mounted.current = false;
            requestGeneration.current += 1;
            if (ownsRequest.current) ai.cancelAnswer();
            if (ownsBuild.current) ai.cancelKnowledge(ownsBuild.current);
            ownsRequest.current = false;
            stopLocked();
        };
    }, [library, ai]);

    useEffect(() => {
        if (!libraryView.loaded || !initialPaperId || (initialSelection.current?.library === library && initialSelection.current.id === initialPaperId)) return;
        initialSelection.current = {library, id: initialPaperId};
        setSelectedPaperIds(initialPaperId && library.getPaper(initialPaperId) ? [initialPaperId] : []);
        setScope(initialPaperId ? 'selected' : 'all');
        setMode('library');
    }, [initialPaperId, library, libraryView.loaded]);

    useEffect(() => {
        // Keep the reader's position when they scroll up during a streaming answer.
        if (messages.length && followingTranscript.current) scrollToLatest();
    }, [messages]);

    useEffect(() => {
        const viewport = transcriptViewport.current;
        if (!viewport) return;
        const observer = new ResizeObserver(() => {
            if (followingTranscript.current) viewport.scrollTop = viewport.scrollHeight;
        });
        observer.observe(viewport);
        return () => observer.disconnect();
    }, []);

    function scrollToLatest() {
        followingTranscript.current = true;
        setShowLatest(false);
        const viewport = transcriptViewport.current;
        if (viewport) viewport.scrollTop = viewport.scrollHeight;
    }

    function continueQuestion() {
        questionInput.current?.focus({preventScroll: true});
    }

    function closeKnowledge() {
        setKnowledgeOpen(false);
        knowledgeTrigger.current?.focus({preventScroll: true});
    }

    function openHypergraph() {
        setKnowledgePane('graph');
        setKnowledgeOpen(true);
        knowledgeTrigger.current?.focus({preventScroll: true});
    }

    function updateMessage(generation: number, epoch: number, id: number, change: (message: AiChatMessage) => AiChatMessage, startedAt?: number) {
        if (!mounted.current || generation !== requestGeneration.current || epoch !== ai.getView().answerEpoch) return;
        setChat((current) => current.epoch !== epoch
            ? current
            : {
                ...current,
                thinkingStartedAt: startedAt ?? current.thinkingStartedAt,
                messages: current.messages.map((message) => message.id === id ? change(message) : message),
            });
    }

    async function addPdfs() {
        if (!onAddPdfs || busy) return;
        setAddingFiles(true);
        setError(null);
        setNotice(null);
        try {
            const ids = await onAddPdfs();
            if (!mounted.current) return;
            const accessible = [...new Set(ids)].filter((id) => library.getPaper(id));
            if (accessible.length) {
                const removedIds = accessible.filter((id) => library.getPaper(id)?.knowledgeExcluded);
                if (removedIds.length) await library.batchUpdate(removedIds, {knowledgeExcluded: false});
                if (!mounted.current) return;
                setScope('selected');
                setSelectedPaperIds((selected) => [...new Set([...selected, ...accessible])]);
                setMode('library');
                setNotice(`已添加 ${accessible.length} 份知识库文件。相同 PDF 只保存一份。`);
            } else setNotice('未添加文件，请选择本地 PDF。');
        } catch (failure) {
            if (mounted.current) setError(errorMessage(failure));
        } finally {
            if (mounted.current) setAddingFiles(false);
        }
    }

    async function changeKnowledge(paper: Paper, included: boolean) {
        if (busy) return;
        setChangingKnowledge(true);
        setError(null);
        setNotice(null);
        try {
            await library.batchUpdate([paper.id], {knowledgeExcluded: !included});
            if (!mounted.current) return;
            if (included) {
                setScope('selected');
                setSelectedPaperIds((ids) => [...new Set([...ids, paper.id])]);
                setMode('library');
            } else {
                setSelectedPaperIds((ids) => ids.filter((id) => id !== paper.id));
                if (!usablePapers.some((item) => item.id !== paper.id)) setMode(null);
            }
            setNotice(included ? '文件已重新加入知识库。' : '文件已从 AI 知识库移除，文献库中的文献和原始 PDF 均保留。');
        } catch (failure) {
            if (mounted.current) setError(errorMessage(failure));
        } finally {
            if (mounted.current) setChangingKnowledge(false);
        }
    }

    async function selectConfiguration(providerId: string, model?: string) {
        if (busy || !libraryView.loaded) return;
        setSwitching(true);
        setError(null);
        setNotice(null);
        try {
            await ai.selectProvider(providerId, model);
            if (mounted.current) setNotice('AI 厂商与模型已切换，可继续当前对话。');
        } catch (failure) {
            if (mounted.current) setError(errorMessage(failure));
        } finally {
            if (mounted.current) setSwitching(false);
        }
    }

    async function buildIndex() {
        if (busy || !canBuildIndex || !scopedCount) return;
        const generation = ++requestGeneration.current;
        const ids = scope === 'selected' ? selectedIds : usablePapers.map((paper) => paper.id);
        ownsBuild.current = ids;
        setBuildingIndex(true);
        setError(null);
        setNotice(null);
        try {
            await ai.buildKnowledge(ids);
            if (mounted.current && generation === requestGeneration.current) setNotice(`知识库${indexLabel}已建立。`);
        } catch (failure) {
            if (mounted.current && generation === requestGeneration.current) setError(errorMessage(failure));
        } finally {
            if (mounted.current && generation === requestGeneration.current) {
                ownsBuild.current = null;
                setBuildingIndex(false);
            }
        }
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        const question = visibleDraft.trim();
        if (busy || ownsRequest.current || !questionReady || !question) return;
        const generation = ++requestGeneration.current;
        const epoch = ai.getView().answerEpoch;
        const history: AiChatTurn[] = [];
        for (let index = 0; index < messages.length - 1; index += 2) {
            const previousQuestion = messages[index];
            const answer = messages[index + 1];
            if (previousQuestion.contextKey !== contextKey || answer.error || answer.streaming || !answer.content.trim()) continue;
            history.push({role: 'user', content: previousQuestion.content}, {
                role: 'assistant',
                content: answer.content
            });
        }
        const answerId = nextMessageId.current + 1;
        const thinking = createThinkingTimer();
        let sawAnswerDelta = false;
        let receiving = true;
        nextMessageId.current += 2;
        ownsRequest.current = true;
        setPending(true);
        setError(null);
        setNotice(null);
        followingTranscript.current = true;
        setShowLatest(false);
        setDraft({text: '', epoch});
        setChat((current) => ({
            epoch,
            messages: [
                ...(current.epoch === epoch ? current.messages : []),
                {id: answerId - 1, contextKey, role: 'user', content: question},
                {
                    id: answerId,
                    contextKey,
                    role: 'assistant',
                    content: '',
                    streaming: true,
                    providerName: provider?.name,
                    model: provider?.model
                },
            ],
        }));
        try {
            const result = await ai.ask(question, {
                history,
                grounding,
                ...(grounding === 'library' ? {ragMode} : {}),
                paperIds: grounding === 'library' && scope === 'selected' ? selectedIds : undefined,
                onDelta: (text) => {
                    if (!receiving || !text) return;
                    if (text.trim()) {
                        sawAnswerDelta = true;
                        thinking.finish();
                    }
                    const duration = thinking.durationMs;
                    updateMessage(generation, epoch, answerId, (message) => ({
                        ...message, content: message.content + text, thinkingDurationMs: duration,
                    }));
                },
                onReasoning: (text) => {
                    if (!receiving || !text) return;
                    thinking.start();
                    updateMessage(generation, epoch, answerId, (message) => ({
                        ...message, reasoning: (message.reasoning ?? '') + text,
                    }), thinking.startedAt);
                },
                onUsage: (usage) => {
                    if (receiving) updateMessage(generation, epoch, answerId, (message) => ({...message, usage}));
                },
            });
            thinking.finish();
            // A non-streaming response can deliver reasoning with the final answer.
            // That gives us the thoughts but no observable thinking interval.
            const duration = result.thinkingDurationMs ?? (sawAnswerDelta ? thinking.durationMs : undefined);
            updateMessage(generation, epoch, answerId, (message) => ({
                ...message,
                streaming: false,
                content: result.text,
                reasoning: result.reasoning ?? message.reasoning,
                thinkingDurationMs: duration,
                usage: result.usage ?? message.usage,
                sources: result.sources,
                retrieval: result.retrieval,
                providerName: result.providerName,
                model: result.model ?? message.model,
                graphContext: result.graphContext,
                retrievalNotice: result.retrievalNotice,
            }));
        } catch (failure) {
            // The failure belongs to this turn, so it is reported on that turn rather
            // than in the panel; a discarded turn takes its error with it.
            thinking.finish();
            const duration = thinking.durationMs;
            const sourceChanged = typeof failure === 'object' && failure !== null
                && 'code' in failure && failure.code === 'KNOWLEDGE_SOURCE_CHANGED';
            const error = errorMessage(failure);
            updateMessage(generation, epoch, answerId, (current) => sourceChanged
                ? {
                    id: current.id,
                    contextKey: current.contextKey,
                    role: 'assistant',
                    content: '',
                    streaming: false,
                    error
                }
                : {...current, streaming: false, thinkingDurationMs: duration, error});
            if (failure instanceof Error && failure.name === 'TimeoutError'
                && mounted.current && generation === requestGeneration.current && epoch === ai.getView().answerEpoch) {
                setDraft({text: question, epoch});
            }
        } finally {
            receiving = false;
            if (mounted.current && generation === requestGeneration.current) {
                ownsRequest.current = false;
                setPending(false);
            }
        }
    }

    function cancel() {
        const epoch = ai.getView().answerEpoch;
        ai.cancelAnswer();
        requestGeneration.current += 1;
        ownsRequest.current = false;
        setPending(false);
        setError(null);
        // A cancelled turn leaves no partial answer in the transcript, so a later
        // follow-up never builds on text the provider never finished. A turn that
        // already completed is kept: there is nothing in flight to withdraw.
        setChat((current) => {
            if (current.epoch !== epoch) return current;
            const streaming = current.messages.find((message) => message.streaming);
            if (!streaming) return current;
            const asked = lastUserId(current.messages);
            return {
                ...current,
                messages: current.messages.filter((message) => message.id !== streaming.id && message.id !== asked)
            };
        });
        setNotice('回答已取消。');
    }

    function cancelIndex() {
        requestGeneration.current += 1;
        ai.cancelKnowledge(ownsBuild.current ?? []);
        ownsBuild.current = null;
        setBuildingIndex(false);
        setNotice('索引构建已取消。');
    }

    async function openSource(source: Pick<AiSource, 'paperId' | 'page'>) {
        const epoch = ai.getView().answerEpoch;
        if (!library.getPaper(source.paperId)) return;
        try {
            await onOpenPaper(source.paperId, source.page);
        } catch (failure) {
            if (mounted.current && epoch === ai.getView().answerEpoch) setError(errorMessage(failure));
        }
    }

    return (
        <section className="ai-assistant" aria-labelledby="ai-assistant-title">
            <header className="ai-assistant-header">
                {historyControl}
                <h1 id="ai-assistant-title"><Sparkles size={17} aria-hidden="true"/>AI 研究助手</h1>
                <div className="ai-compact-config" role="group" aria-label="AI 厂商与模型选择">
                    <label>
                        <span>厂商</span>
                        <select aria-label="AI 厂商" value={selectedProviderId ?? ''}
                                disabled={busy || !libraryView.loaded || !libraryView.snapshot.ai.providers.length}
                                onChange={(event) => void selectConfiguration(event.target.value)}>
                            {!selectedProviderId ? <option value="" disabled>请选择厂商</option> : null}
                            {selectedProviderId && !profile ?
                                <option value={selectedProviderId} disabled>原厂商已删除，请重新选择</option> : null}
                            {libraryView.snapshot.ai.providers.map((profile) => <option key={profile.id}
                                                                                        value={profile.id}>{profile.name}</option>)}
                        </select>
                    </label>
                    <label>
                        <span>模型</span>
                        <select aria-label="聊天模型" value={selectedModel}
                                disabled={busy || !libraryView.loaded || !provider}
                                onChange={(event) => {
                                    if (provider) void selectConfiguration(provider.id, event.target.value);
                                }}>
                            {!profile ? <option value={selectedModel}>请先配置厂商与模型</option> : <>
                                {!modelAvailable ? <option value={selectedModel} disabled>{selectedModel || '原模型'} ·
                                    不可用</option> : null}
                                {providerModels(profile).map((model) => <option key={model}
                                                                                value={model}>{model}</option>)}
                            </>}
                        </select>
                    </label>
                </div>
                <div className="ai-header-actions">
                    {onOpenSettings ? (
                        <button type="button" onClick={onOpenSettings}><Settings size={16} aria-hidden="true"/>AI 设置
                        </button>
                    ) : null}
                </div>
            </header>
            <div className="ai-workspace-feedback">
                {switching ? <p className="ai-muted" role="status">正在切换 AI 配置…</p> : null}
                {activity.sessionError ? <div className="ai-form-actions">
                    <p className="settings-error" role="alert">{activity.sessionError}</p>
                    <button type="button" disabled={activity.sessionSaving}
                            onClick={() => void ai.flushAssistantSession().catch(() => undefined)}>重试保存对话
                    </button>
                </div> : null}
                {selectionUnavailable ? <p className="settings-error" role="alert">{!profile
                    ? '此会话使用的厂商配置已删除，请重新选择厂商和模型。聊天记录与原选择仍然保留。'
                    : '此会话使用的模型已不在厂商配置中，请重新选择模型。聊天记录与原选择仍然保留。'}</p> : null}
                {!configured && !selectionUnavailable ? (
                    <div className="ai-setup-notice">
                        <p>{provider ? '当前厂商的密钥已加密保存，请前往 AI 设置输入密码解锁。' : '请先配置 AI 厂商和模型。'}</p>
                        {onOpenSettings ? <button type="button" onClick={onOpenSettings}>打开 AI 设置</button> : null}
                    </div>
                ) : null}
                {configured && grounding === 'library' && cloudKnowledge && !activity.milvusReady ? (
                    <p className="settings-error" role="alert">云端检索需要在 AI 设置中输入 Milvus 地址和访问令牌。</p>
                ) : null}
                {configured && grounding === 'library' && cloudKnowledge && !provider?.embeddingModel ? (
                    <p className="settings-error" role="alert">云端检索需要在 AI 设置中配置 Embedding
                        模型；也可以切换为直接与模型对话。</p>
                ) : null}
                {buildingIndex ? <div className="ai-knowledge-actions">
                    <span role="status">正在构建知识库{indexLabel}…</span>
                    <button type="button" onClick={cancelIndex}>取消索引构建</button>
                </div> : null}
                {graphBuilding && !(knowledgeOpen && knowledgePane === 'graph') ? <div className="ai-knowledge-actions">
                    <span role="status">正在构建超图索引…</span>
                    <button type="button" onClick={openHypergraph}>查看超图构建进度</button>
                </div> : null}
                {addingFiles ? <p className="ai-working-message" role="status">正在添加并索引文件…</p> : null}
                {error || libraryView.error ? (
                    <p className="settings-error" role="alert">{error ?? libraryView.error}</p>
                ) : null}
                {activity.knowledgeCleanupError ? (
                    <p className="settings-error" role="alert">{activity.knowledgeCleanupError}</p>
                ) : null}
                {notice ? <p className="ai-muted" role="status">{notice}</p> : null}
            </div>
            <section className="ai-transcript-viewport" aria-label="对话正文" ref={transcriptViewport}
                     onScroll={(event) => {
                         const viewport = event.currentTarget;
                         const nearBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 48;
                         followingTranscript.current = nearBottom;
                         setShowLatest(!nearBottom);
                     }}>
                <div className="ai-assistant-body">
                    {messages.length ? (
                        <div className="ai-chat-transcript" aria-label="AI 对话记录" aria-live="polite">
                            {messages.map((message) => message.role === 'user' ? (
                                <Bubble className="ai-chat-user" key={message.id} placement="end" shape="corner"
                                        classNames={{body: 'ai-bubble-user-body', content: 'ai-bubble-question'}}
                                        content={<div className="ai-answer-text">{message.content}</div>}/>
                            ) : (
                                <Bubble className="ai-chat-assistant" key={message.id} placement="start"
                                        variant="borderless"
                                        classNames={{body: 'ai-bubble-answer-body', content: 'ai-bubble-answer'}}
                                        content={
                                            <AssistantAnswer message={message}
                                                             thinkingStartedAt={message.streaming ? chat.thinkingStartedAt : undefined}
                                                             onOpenSource={(source) => void openSource(source)}
                                                             onOpenHypergraph={openHypergraph}/>
                                        }/>
                            ))}
                        </div>
                    ) : !busy && configured ? (
                        <div className="ai-answer-empty">
                            <Welcome variant="borderless" icon={<BookOpen size={25} aria-hidden="true"/>}
                                     title="从一个问题开始"
                                     description={grounding === 'library' ? '从文献中梳理结论、比较方法或查找原文。' : '向当前模型提问，或添加 PDF 开始文献问答。'}/>
                            {!visibleDraft ?
                                <Prompts wrap items={questionPrompts[grounding].map((label) => ({key: label, label}))}
                                         onItemClick={({data}) => {
                                             setDraft({text: data.key, epoch: ai.getView().answerEpoch});
                                             continueQuestion();
                                         }}/> : null}
                        </div>
                    ) : null}
                    {configured && grounding === 'direct' ? (
                        <p className="ai-mode-note">{usablePapers.length
                            ? '当前模式不检索文献或附带来源。'
                            : '知识库还没有可检索的文件，当前为纯模型对话。导入 PDF 后可切换为文献检索。'}</p>
                    ) : null}
                </div>
            </section>
            <footer className="ai-composer">
                <div className="ai-composer-inner">
                    {showLatest && messages.length ?
                        <button className="ai-jump-latest" type="button" onClick={scrollToLatest}><ArrowDown size={15}
                                                                                                             aria-hidden="true"/>回到最新回答
                        </button> : null}
                    <form className="ai-composer-card" onSubmit={(event) => void submit(event)}>
            <textarea ref={questionInput} aria-label="科研问题" maxLength={maxQuestionLength} value={visibleDraft}
                      disabled={busy} rows={2}
                      placeholder="输入你的研究问题…"
                      onChange={(event) => setDraft({
                          text: event.target.value.slice(0, maxQuestionLength),
                          epoch: ai.getView().answerEpoch
                      })}/>
                        <div className="ai-composer-toolbar">
                            <div className="ai-composer-context">
                                <div className="ai-answer-mode" role="group" aria-label="回答方式">
                                    <label>
                                        <input type="radio" name="ai-grounding" aria-label="检索本地文献并附来源"
                                               checked={grounding === 'library'}
                                               disabled={busy || !usablePapers.length}
                                               onChange={() => setMode('library')}/>
                                        <span>文献问答</span>
                                    </label>
                                    <label>
                                        <input type="radio" name="ai-grounding" aria-label="直接与模型对话"
                                               checked={grounding === 'direct'}
                                               disabled={busy} onChange={() => setMode('direct')}/>
                                        <span>直接对话</span>
                                    </label>
                                </div>
                                {grounding === 'library' ? (
                                    <div className="ai-rag-mode" role="group" aria-label="文献检索模式">
                                        <button type="button" aria-pressed={ragMode === 'hybrid'} disabled={busy}
                                                title="标准检索（Hybrid）" onClick={() => setRagMode('hybrid')}>标准检索
                                        </button>
                                        <button type="button" aria-pressed={ragMode === 'hypergraph'} disabled={busy}
                                                title="超图推理（HyperGraph）" onClick={() => setRagMode('hypergraph')}>
                                            <Network size={13} aria-hidden="true"/>超图推理
                                        </button>
                                    </div>
                                ) : null}
                                {!busy && messages.some((message) => message.role === 'assistant' && !message.streaming) ? (
                                    <button className="ai-follow-up" type="button"
                                            onClick={continueQuestion}>继续提问</button>
                                ) : null}
                                <details className="ai-knowledge-disclosure" open={knowledgeOpen}
                                         onToggle={(event) => setKnowledgeOpen(event.currentTarget.open)}
                                         onKeyDown={(event) => {
                                             if (event.key === 'Escape' && knowledgeOpen) {
                                                 event.preventDefault();
                                                 event.stopPropagation();
                                                 closeKnowledge();
                                             }
                                         }}>
                                    <summary ref={knowledgeTrigger}>
                                        <span><BookOpen size={15} aria-hidden="true"/>知识库与检索范围</span>
                                        <small>{grounding === 'direct' ? '当前未使用' : `${scope === 'all' ? '全部' : '已选'} ${scopedCount} 份 · ${ragMode === 'hypergraph' ? '超图推理' : knowledgeLabel}`}</small>
                                        <ChevronUp size={13} aria-hidden="true" className="ai-knowledge-chevron"/>
                                    </summary>
                                    <div
                                        className={`ai-knowledge-popover${knowledgePane === 'graph' ? ' ai-knowledge-popover-graph' : ''}`}>
                                        <div className="ai-knowledge-heading">
                                            <div className="ai-knowledge-panes" role="group"
                                                 aria-label="知识库管理页面">
                                                <button type="button" aria-pressed={knowledgePane === 'files'}
                                                        onClick={() => setKnowledgePane('files')}>知识库文件
                                                </button>
                                                <button type="button" aria-pressed={knowledgePane === 'graph'}
                                                        onClick={() => setKnowledgePane('graph')}>
                                                    <Network size={14} aria-hidden="true"/>超图索引
                                                </button>
                                            </div>
                                            <button type="button" aria-label="关闭知识库" onClick={closeKnowledge}><X
                                                size={15} aria-hidden="true"/></button>
                                        </div>
                                        {knowledgePane === 'files' ?
                                            <fieldset aria-label="知识库文件" className="ai-knowledge-files"
                                                      disabled={busy || !libraryView.loaded}>
                                                <div className="ai-knowledge-actions">
                                                    <button type="button"
                                                            disabled={grounding === 'direct' || !canBuildIndex || !scopedCount}
                                                            onClick={() => void buildIndex()}>重建{indexLabel}</button>
                                                    <span
                                                        className="ai-muted">{usablePapers.length} 份可检索 · 已选范围 {scopedCount} 份</span>
                                                </div>
                                                <p className="ai-muted">{cloudKnowledge
                                                    ? provider?.embeddingModel ? `云端 Milvus 向量检索 · ${provider.embeddingModel}`
                                                        : '云端 Milvus · 尚未配置 Embedding 模型，暂不可检索。'
                                                    : provider?.embeddingModel ? `本地混合检索 · SQLite BM25 与向量结果通过 RRF 合并 · ${provider.embeddingModel}`
                                                        : '当前使用 SQLite BM25 全文检索。配置 Embedding 模型后，可用 RRF 合并全文与向量结果。'}</p>
                                                {cloudKnowledge ?
                                                    <p className="ai-muted">加密文献不加入云端检索；需要时请切换本地模式。</p> : null}
                                                {milvusConfigured && ragMode === 'hypergraph' ?
                                                    <p className="ai-muted">超图推理使用本地检索。切回标准检索可管理
                                                        Milvus 向量索引。</p> : null}
                                                <p className="ai-muted">移除文件只影响 AI
                                                    知识库，文献库中的文献仍会保留，可随时重新加入。</p>
                                                {!knowledgePapers.length ?
                                                    <p className="ai-muted">知识库还没有文件。添加 PDF
                                                        后会保存到本地文献库并建立索引；仅打开阅读的文件不会自动加入。</p> : <>
                                                        <div className="ai-knowledge-scope" role="group"
                                                             aria-label="问答范围">
                                                            <label><input type="radio" name="knowledge-scope"
                                                                          checked={scope === 'all'}
                                                                          disabled={grounding === 'direct'}
                                                                          onChange={() => setScope('all')}/>全部可检索文献</label>
                                                            <label><input type="radio" name="knowledge-scope"
                                                                          checked={scope === 'selected'}
                                                                          disabled={grounding === 'direct'}
                                                                          onChange={() => setScope('selected')}/>指定文件（可多选）</label>
                                                        </div>
                                                        <input type="search" aria-label="搜索知识库文件"
                                                               placeholder="按论文标题或文件名查找"
                                                               disabled={grounding === 'direct'} value={fileQuery}
                                                               onChange={(event) => setFileQuery(event.target.value)}
                                                               onKeyDown={(event) => {
                                                                   if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault();
                                                               }}/>
                                                        <div className="ai-knowledge-list">
                                                            {matchingPapers.length ?
                                                                <BookList compact showHeader={false} label="知识库文献"
                                                                          items={matchingPapers.map(paperBookItem)}
                                                                          columns={['selection', 'name', 'actions']}
                                                                          selection={{
                                                                              selectedKeys: new Set((scope === 'all' ? usablePapers.map((paper) => paper.id) : selectedIds).map((id) => `paper:${id}`)),
                                                                              nameSelects: true,
                                                                              itemLabel: (item) => `选择知识库文件 ${item.name}`,
                                                                              isDisabled: ({source: paper}) => grounding === 'direct' || !hasKnowledgeText(paper) || (cloudKnowledge && encryptedIds.has(paper.id)),
                                                                              onChange: ({source: paper}, checked) => {
                                                                                  setSelectedPaperIds((ids) => {
                                                                                      const previous = scope === 'all' ? usablePapers.map((item) => item.id) : ids;
                                                                                      return checked ? [...new Set([...previous, paper.id])] : previous.filter((id) => id !== paper.id);
                                                                                  });
                                                                                  setScope('selected');
                                                                              },
                                                                          }}
                                                                          renderNameDetails={({source: paper}) => <>
                                                                              <small>{paper.pageCount} 页
                                                                                  · {hasKnowledgeText(paper) ? '文本可检索' : paper.indexStatus === 'pending' ? '正在建立索引' : '没有可检索文本，请重新索引或补充摘要'}</small>
                                                                              {activity.indexingPaperIds?.includes(paper.id) ?
                                                                                  <small>正在构建知识库索引…</small>
                                                                                  : activity.indexedPaperIds?.includes(paper.id) ?
                                                                                      <small>知识库索引已建立</small> : null}
                                                                              {activity.knowledgeErrors?.[paper.id] ?
                                                                                  <small
                                                                                      className="settings-error">{activity.knowledgeErrors[paper.id]}</small> : null}
                                                                          </>}
                                                                          renderActions={({source: paper, name}) =>
                                                                              <button type="button"
                                                                                      aria-label={`移除知识库文件 ${name}`}
                                                                                      title="仅从 AI 知识库移除，保留文献库中的文献"
                                                                                      onClick={() => void changeKnowledge(paper, false)}>
                                                                                  <Trash2 size={14} aria-hidden="true"/>移除
                                                                              </button>}/> : null}
                                                            {!matchingPapers.length ?
                                                                <p className="ai-muted">没有匹配的知识库文件。</p> : null}
                                                        </div>
                                                    </>}
                                                {removedPapers.length ? <details className="ai-knowledge-removed">
                                                    <summary><ChevronRight size={13} aria-hidden="true" className="ai-disclosure-chevron"/>已移除文件（{removedPapers.length}）</summary>
                                                    <div className="ai-knowledge-list">
                                                        <BookList compact showHeader={false} label="已移除的知识库文献"
                                                                  items={removedPapers.map(paperBookItem)}
                                                                  columns={['name', 'actions']}
                                                                  renderNameDetails={() =>
                                                                      <small>仍保存在文献库中</small>}
                                                                  renderActions={({source: paper, name}) => <button
                                                                      type="button"
                                                                      aria-label={`重新加入知识库文件 ${name}`}
                                                                      onClick={() => void changeKnowledge(paper, true)}>
                                                                      <Plus size={14} aria-hidden="true"/>重新加入
                                                                  </button>}/>
                                                    </div>
                                                </details> : null}
                                                {grounding === 'library' && scope === 'selected' && !scopedCount && knowledgePapers.length ?
                                                    <p className="ai-muted">请选择至少一份有可检索文本的文件。</p> : null}
                                            </fieldset> : knowledgeOpen ?
                                                <HypergraphPanel key={JSON.stringify([...graphPaperIds].sort())} ai={ai}
                                                                 paperIds={graphPaperIds}
                                                                 paperTitle={(id) => {
                                                                     const paper = library.getPaper(id);
                                                                     return paper?.metadata.title || paper?.fileName;
                                                                 }}
                                                                 canBuild={configured}
                                                                 disabled={(busy && !graphBuilding) || !libraryView.loaded}
                                                                 configurationKey={graphConfiguration}
                                                                 onOpenClaim={(paperId, page) => {
                                                                     closeKnowledge();
                                                                     void openSource({paperId, page});
                                                                 }}/> : null}
                                    </div>
                                </details>
                                {onAddPdfs ?
                                    <button className="ai-add-pdf" type="button" disabled={busy || !libraryView.loaded}
                                            onClick={() => {
                                                setKnowledgePane('files');
                                                setKnowledgeOpen(true);
                                                void addPdfs();
                                            }}><Plus size={14} aria-hidden="true"/>添加本地 PDF</button> : null}
                            </div>
                            <div className="ai-composer-actions">
                                <ConversationUsage messages={messages} onOpenUsage={onOpenUsage}
                                                   contextWindow={modelAvailable ? provider?.contextWindow : undefined}
                                                   providerName={provider?.name} model={selectedModel}/>
                                {visibleDraft.length > 0 ? <small className="ai-draft-count">{visibleDraft.length} / {maxQuestionLength}</small> : null}
                                {pending || activity.asking
                                    ?
                                    <button type="button" className="ai-stop-answer" onClick={cancel}><Square size={14}
                                                                                                              aria-hidden="true"/>取消回答
                                    </button>
                                    : <button type="submit" className="primary-action"
                                              disabled={!questionReady || busy || !visibleDraft.trim()}>
                                        <Send size={15}
                                              aria-hidden="true"/>{grounding === 'direct' ? '发送问题' : '检索并提问'}
                                    </button>}
                            </div>
                        </div>
                    </form>
                    <p className="ai-assistant-privacy">
                        <ShieldCheck size={14} aria-hidden="true"/>相关摘录、对话历史和问题会发送给所选厂商。锁定的文献不参与检索。
                    </p>
                </div>
            </footer>
        </section>
    );
}

function lastUserId(messages: AiChatMessage[]): number | undefined {
    return messages.filter((message) => message.role === 'user').at(-1)?.id;
}

function AssistantAnswer({message, thinkingStartedAt, onOpenSource, onOpenHypergraph}: {
    message: AiChatMessage;
    thinkingStartedAt?: number;
    onOpenSource(source: Pick<AiSource, 'paperId' | 'page'>): void;
    onOpenHypergraph(): void;
}) {
    const graph = message.graphContext;
    const retrieval = message.retrieval === 'local-hypergraph' && graph
        ? `本地超图检索（命中 ${graph.entities.length} 个实体 · ${graph.hyperedges.length} 条论断）`
        : message.retrieval && retrievalLabels[message.retrieval];
    const metadata = [message.providerName, message.model, retrieval]
        .filter(Boolean).join(' · ');
    const hasAnswer = Boolean(message.content.trim());
    return (
        <article className="ai-chat-answer-main" aria-label="助手消息">
            {metadata ? <header className="ai-message-meta">{metadata}</header> : null}
            {message.reasoning ? (
                <ThinkingBlock reasoning={message.reasoning} thinkingStartedAt={thinkingStartedAt}
                               isThinking={Boolean(message.streaming && !hasAnswer && thinkingStartedAt !== undefined)}
                               thinkingDurationMs={message.thinkingDurationMs}/>
            ) : null}
            {message.error ? <p className="settings-error" role="alert">{message.error}</p> : null}
            {hasAnswer ? <div className="ai-answer-text">{message.content}</div> : null}
            {message.retrievalNotice ? (
                <div className="ai-hypergraph-notice">
                    <span>{message.retrievalNotice}</span>
                    <button type="button" onClick={onOpenHypergraph}>查看超图索引</button>
                </div>
            ) : null}
            {message.streaming && !hasAnswer && !message.reasoning ? <p className="ai-working-message" role="status">
                {message.contextKey === 'direct' ? '正在生成回答…' : '正在检索文献并生成回答…'}
            </p> : null}
            {message.sources?.length ? (
                <details className="ai-sources-panel">
                    <summary><ChevronRight size={13} aria-hidden="true" className="ai-disclosure-chevron"/><BookOpen size={15} aria-hidden="true"/><span>{message.sources.length} 条来源</span>
                    </summary>
                    <div className="ai-source-list" aria-label="回答来源">
                        {message.sources.map((source) => (
                            <button key={source.label} type="button" className="ai-source-card"
                                    aria-label={`${source.label} ${source.title} 第 ${source.page} 页`}
                                    onClick={() => onOpenSource(source)}>
                                <span
                                    className="ai-source-heading"><strong>{source.label}</strong><span>第 {source.page} 页</span></span>
                                <span className="ai-source-title">{source.title}</span>
                                <span className="ai-source-excerpt">{source.excerpt}</span>
                            </button>
                        ))}
                    </div>
                </details>
            ) : null}
            {graph ? (
                <HypergraphReasoning context={graph}
                                     paperTitle={(id) => message.sources?.find((source) => source.paperId === id)?.title}
                                     onOpenClaim={(paperId, page) => onOpenSource({paperId, page})}/>
            ) : null}
            <AiMessageFooter text={message.error ? undefined : message.content} usage={message.usage}
                             streaming={message.streaming}/>
        </article>
    );
}

function ConversationUsage({messages, contextWindow, providerName, model, onOpenUsage}: {
    messages: AiChatMessage[];
    contextWindow?: number;
    providerName?: string;
    model: string;
    onOpenUsage?(): void;
}) {
    let totals: AiTokenUsage | undefined;
    let latestUsage: AiTokenUsage | undefined;
    for (const message of messages) {
        const {usage} = message;
        if (message.role !== 'assistant' || !usage) continue;
        totals = {
            promptTokens: (totals?.promptTokens ?? 0) + usage.promptTokens,
            completionTokens: (totals?.completionTokens ?? 0) + usage.completionTokens,
            totalTokens: (totals?.totalTokens ?? 0) + usage.totalTokens,
            estimated: Boolean(totals?.estimated || usage.estimated),
        };
        // A model switch keeps cumulative costs but a different model's last input
        // is only useful against the window for which it was counted.
        if ((!message.providerName || message.providerName === providerName) && (!message.model || message.model === model)) {
            latestUsage = usage;
        }
    }
    if (!totals) return null;

    const tokenDetails = `累计输入 ${totals.promptTokens.toLocaleString('zh-CN')} · 累计输出 ${totals.completionTokens.toLocaleString('zh-CN')} · 合计 ${totals.totalTokens.toLocaleString('zh-CN')}${totals.estimated ? ' · 含估算' : ''}`;
    return (
        <div className="ai-conversation-metrics">
      <span className="ai-conversation-usage" role="group" aria-label={`本会话 Token：${tokenDetails}`}
            title={tokenDetails}>
        {onOpenUsage ?
            <button type="button" className="ai-usage-link" onClick={onOpenUsage} aria-label="查看 AI 用量与可观测">
                本会话 <strong>{totals.estimated ? '~' : ''}{formatTokenCount(totals.totalTokens)} tokens</strong>
            </button> : <>本会话 <strong>{totals.estimated ? '~' : ''}{formatTokenCount(totals.totalTokens)} tokens</strong></>}
      </span>
            {latestUsage && contextWindow && Number.isFinite(contextWindow) && contextWindow > 0
                ? <ContextUsage usage={latestUsage} contextWindow={contextWindow}/> : null}
        </div>
    );
}

function ContextUsage({usage, contextWindow}: { usage: AiTokenUsage; contextWindow: number }) {
    const ratio = usage.promptTokens / contextWindow;
    const warning = ratio > 0.8;
    const label = `上下文 ${usage.estimated ? '~' : ''}${Math.round(ratio * 100)}%`;
    const detail = `${label} · 此模型最近一轮输入 ${usage.promptTokens.toLocaleString('zh-CN')} / ${contextWindow.toLocaleString('zh-CN')} Token${warning ? ' · 接近上下文上限' : ''}`;
    return (
        <span className={`ai-context-usage${warning ? ' is-warning' : ''}`} title={detail}>
      <progress aria-label="最近一轮上下文占用" aria-valuetext={detail}
                max={contextWindow} value={Math.min(usage.promptTokens, contextWindow)}/>
      <span aria-hidden="true">{label}</span>
    </span>
    );
}

function hasKnowledgeText(paper: Paper): boolean {
    return paper.indexStatus !== 'pending' && (paper.pages.some((page) => page.text.trim()) || Boolean(paper.metadata.abstract.trim()));
}
