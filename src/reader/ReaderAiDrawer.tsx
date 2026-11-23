import { ArrowUp, BookOpen, RotateCcw, Settings, Sparkles, Square } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { AiService, ReaderAiAnswer } from '../ai/aiService';
import type { ReaderAiScope } from '../ai/readerSources';
import { useLibraryView } from '../app/ResearchContext';
import type { DocumentSession } from '../documents/documentModels';
import { errorMessage, type LibraryService } from '../library/libraryService';
import { ReaderDrawer } from './ReaderDrawer';
import './readerAiDrawer.css';

export type ReaderAiTurn = { question: string; context: string; answer: ReaderAiAnswer };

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
  onClose(): void;
};

const starterQuestions = [
  { label: '总结当前页', question: '请概括当前页的主要内容。', scope: 'page' },
  { label: '梳理全文要点', question: '这份文档主要讲了什么？请梳理核心观点。', scope: 'document' },
] as const;

export function ReaderAiDrawer({
  ai, library, session, turns, readPageText, onAddTurn, onClear, onJumpToPage, onOpenSettings, onClose,
}: ReaderAiDrawerProps) {
  const libraryView = useLibraryView(library);
  const activity = useSyncExternalStore(ai.subscribe, ai.getView);
  const settings = libraryView.snapshot.ai;
  const provider = settings.providers.find(({ id }) => id === settings.activeProviderId);
  const configured = Boolean(provider && activity.keyProviderIds.includes(provider.id));
  const ready = session.status === 'ready' && Boolean(session.totalPages);
  const [scope, setScope] = useState<ReaderAiScope>('page');
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<{ question: string; context: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followAnswer = useRef(true);

  useLayoutEffect(() => () => { request.current?.abort(); }, []);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [ready, configured]);
  useLayoutEffect(() => {
    const viewport = transcript.current;
    if (viewport && followAnswer.current) viewport.scrollTop = viewport.scrollHeight;
  }, [turns, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!configured || !ready || !session.totalPages || request.current || !question) return;

    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const context = scope === 'page' ? `第 ${session.page} 页` : '全文';
    followAnswer.current = true;
    setError(null);
    setPending({ question, context, text: '' });
    setDraft('');
    try {
      const answer = await ai.askAboutDocument(question, {
        title: session.title,
        paperId: session.source.kind === 'library' ? session.source.paperId : undefined,
        scope, currentPage: session.page, pageCount: session.totalPages, readPageText, signal,
        history: turns.slice(-10).flatMap(({ question: previousQuestion, answer }) => [
          { role: 'user', content: previousQuestion }, { role: 'assistant', content: answer.text },
        ]),
        onDelta: (text) => {
          if (!signal.aborted) setPending((current) => current && { ...current, text: current.text + text });
        },
      });
      if (!signal.aborted) onAddTurn({ question, context, answer });
    } catch (failure) {
      if (!signal.aborted) {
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
    request.current?.abort();
    request.current = null;
    if (pending) setDraft(pending.question);
    setPending(null);
    input.current?.focus({ preventScroll: true });
  }

  return (
    <ReaderDrawer id="reader-ai" title="AI 阅读助手" icon={<Sparkles size={16} aria-hidden="true" />} onClose={onClose}
      headerActions={<>
        <button type="button" className="toolbar-icon-button" onClick={() => { onClear(); setError(null); setDraft(''); input.current?.focus(); }}
          disabled={Boolean(pending) || turns.length === 0} aria-label="清空阅读对话" title="清空阅读对话"><RotateCcw size={15} aria-hidden="true" /></button>
        <button type="button" className="toolbar-icon-button" onClick={onOpenSettings} aria-label="AI 设置" title="AI 设置">
          <Settings size={15} aria-hidden="true" />
        </button>
      </>}>
      <div className="reader-ai-document" title={session.title}>
        <BookOpen size={15} aria-hidden="true" /> <span>{session.title}</span>
      </div>
      <div className="reader-ai-transcript" aria-label="阅读对话记录" ref={transcript} onScroll={(event) => {
        const viewport = event.currentTarget;
        followAnswer.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 48;
      }}>
        {turns.map(({ question, context, answer }, index) => <article className="reader-ai-turn" key={index}>
          <div className="reader-ai-question"><small>{context}</small>{question}</div>
          <div className="reader-ai-answer">
            {answer.text.split(/(\[S\d+\])/g).map((part, partIndex) => {
              const source = answer.sources.find(({ label }) => `[${label}]` === part);
              return source ? <button key={partIndex} type="button" className="reader-ai-citation"
                aria-label={`${source.label} 第 ${source.page} 页`} title={`跳到第 ${source.page} 页`}
                onClick={() => onJumpToPage(source.page)}>{source.label}</button> : <Fragment key={partIndex}>{part}</Fragment>;
            })}
          </div>
          <div className="reader-ai-sources" aria-label="参考页">
            {answer.sources.map(({ label, page, excerpt }) => <button key={label} type="button" title={excerpt}
              onClick={() => onJumpToPage(page)}>第 {page} 页</button>)}
          </div>
        </article>)}
        {pending ? <article className="reader-ai-turn">
          <div className="reader-ai-question"><small>{pending.context}</small>{pending.question}</div>
          {pending.text ? <div className="reader-ai-answer">{pending.text}</div> : <div role="status">正在读取文档并生成回答…</div>}
        </article> : null}
        {turns.length === 0 && !pending ? <div className="reader-ai-empty">
          <div className="reader-ai-empty-icon"><Sparkles size={22} aria-hidden="true" /></div>
          <h3>向这份 PDF 提问</h3>
          {!libraryView.loaded ? <p role="status">正在加载 AI 设置…</p>
            : !configured ? <><p>添加 AI 厂商，或解锁已保存的密钥后即可提问。</p>
              <button type="button" onClick={onOpenSettings}>打开 AI 设置</button></>
            : !ready ? <p role="status">{session.status === 'error' ? 'PDF 加载失败，请重新打开文档。' : '等待 PDF 加载完成。'}</p>
            : <div className="reader-ai-starters">{starterQuestions.map(({ label, question, scope }) => (
              <button key={scope} type="button" onClick={() => { setScope(scope); setDraft(question); input.current?.focus(); }}>{label}</button>
            ))}</div>}
        </div> : null}
      </div>
      <form className="reader-ai-composer" onSubmit={(event) => void submit(event)}>
        {error ? <p role="alert" className="settings-error">{error}</p> : null}
        <div className="reader-ai-input">
          <textarea ref={input} aria-label="阅读问题" placeholder="输入问题，或追问上一个回答…" rows={2} maxLength={4000}
            value={draft} disabled={!configured || !ready} readOnly={Boolean(pending)} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} />
          <div className="reader-ai-input-actions">
            <select aria-label="提问范围" value={scope} disabled={Boolean(pending)} onChange={(event) => setScope(event.target.value === 'page' ? 'page' : 'document')}>
              <option value="page">当前页 · 第 {session.page} 页</option>
              <option value="document">全文</option>
            </select>
            {pending ? <button type="button" className="toolbar-icon-button" aria-label="停止回答" title="停止回答" onClick={stopAnswer}><Square size={15} aria-hidden="true" /></button>
              : <button type="submit" className="primary-action reader-ai-send" aria-label="发送问题" title="发送问题"
                disabled={!configured || !ready || !draft.trim()}><ArrowUp size={17} aria-hidden="true" /></button>}
          </div>
        </div>
        {configured ? <small className="reader-ai-provider">所选范围内的摘录将发送给 {provider?.name}</small> : null}
      </form>
    </ReaderDrawer>
  );
}
