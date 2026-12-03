import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiService, type ReaderAiAnswer } from '../ai/aiService';
import type { DocumentSession } from '../documents/documentModels';
import { createReadingHistory } from '../documents/readingHistory';
import { LibraryService } from '../library/libraryService';
import { ReaderAiDrawer, type ReaderAiTurn } from './ReaderAiDrawer';

const session: DocumentSession = {
  id: 'first',
  documentKey: 'desktop:/papers/first.pdf',
  title: 'first.pdf',
  source: { kind: 'desktop-path', path: '/papers/first.pdf', name: 'first.pdf' },
  page: 2,
  totalPages: 3,
  progress: 2 / 3,
  zoom: 1,
  history: createReadingHistory(2),
  status: 'ready',
  errorMessage: null,
  restored: false,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

async function setup() {
  const library = new LibraryService({
    load: async () => ({ revision: 0, data: null }),
    commit: async (expected) => expected + 1,
    readFile: async () => new Uint8Array(),
  });
  const ai = new AiService(library);
  await ai.saveProvider({ name: '测试厂商', baseUrl: 'https://example.test/v1', model: 'paper-model' }, 'fixture-key');
  const added = vi.fn<(turn: ReaderAiTurn) => void>();
  const onJumpToPage = vi.fn();
  const props = { ai, library, session, readPageText: vi.fn(), onJumpToPage, onOpenSettings: vi.fn(), onClose: vi.fn() };
  function ConnectedDrawer() {
    const [turns, setTurns] = useState<ReaderAiTurn[]>([]);
    return <ReaderAiDrawer {...props} turns={turns} onAddTurn={(turn) => {
      added(turn);
      setTurns((current) => [...current, turn]);
    }} onClear={() => setTurns([])} />;
  }
  return { ai, added, onJumpToPage, ConnectedDrawer };
}

function submit(question: string) {
  fireEvent.change(screen.getByRole('textbox', { name: '阅读问题' }), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: '发送问题' }));
}

function mockRequest(ai: AiService) {
  let callbacks!: Parameters<AiService['askAboutDocument']>[1];
  let finish!: (answer: ReaderAiAnswer) => void;
  const request = vi.spyOn(ai, 'askAboutDocument').mockImplementationOnce((_question, options) => {
    callbacks = options;
    return new Promise((resolve) => { finish = resolve; });
  });
  return { request, callbacks: () => callbacks, finish: (answer: ReaderAiAnswer) => finish(answer) };
}

afterEach(() => vi.useRealTimers());

describe('ReaderAiDrawer', () => {
  it('streams reasoning, freezes on answer text, and keeps usage, timing and citations with the completed turn', async () => {
    const { ai, added, onJumpToPage, ConnectedDrawer } = await setup();
    const pending = mockRequest(ai);
    vi.useFakeTimers();
    render(<ConnectedDrawer />);
    submit('解释第二页');
    expect(screen.getByText('paper-model · PDF 摘录')).toBeInTheDocument();
    act(() => pending.callbacks().onReasoning?.('检查第二页的证据'));
    const details = screen.getByText('正在思考… 0.0s').closest('details')!;
    expect(details.open).toBe(true);
    act(() => vi.advanceTimersByTime(2400));
    expect(screen.getByText('正在思考… 2.4s')).toBeInTheDocument();
    act(() => pending.callbacks().onDelta?.('第二页的结论 [S1]'));
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText('已思考 2.4s'));
    expect(details.open).toBe(true);
    const usage = { promptTokens: 1200, completionTokens: 80, totalTokens: 1280, reasoningTokens: 12 };
    act(() => pending.callbacks().onUsage?.(usage));
    expect(screen.getByRole('group', { name: /输入 1,200 Token/ })).toHaveTextContent('1.2k');
    expect(screen.queryByRole('button', { name: '复制回答' })).not.toBeInTheDocument();

    const answer = { text: '第二页的结论 [S1]', sources: [{ label: 'S1', page: 2, excerpt: '支持结论的证据' }] };
    await act(async () => { pending.finish(answer); });
    expect(added).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      answer: expect.objectContaining({ reasoning: '检查第二页的证据', thinkingDurationMs: 2400, usage }),
    }));
    expect(screen.getByText('已思考 2.4s').closest('details')).toBe(details);
    expect(details.open).toBe(true);
    expect(screen.getByRole('button', { name: '复制回答' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'S1 第 2 页' }));
    expect(onJumpToPage).toHaveBeenCalledExactlyOnceWith(2);
    ai.dispose();
  });

  it('ignores reasoning and usage from a stopped request when the user sends another question', async () => {
    const { ai, added, ConnectedDrawer } = await setup();
    const first = mockRequest(ai);
    render(<ConnectedDrawer />);
    submit('先问这个');
    const stale = first.callbacks();
    act(() => stale.onReasoning?.('已停止的思考'));
    fireEvent.click(screen.getByRole('button', { name: '停止回答' }));
    expect(stale.signal.aborted).toBe(true);
    expect(screen.getByRole('textbox', { name: '阅读问题' })).toHaveValue('先问这个');
    const second = mockRequest(ai);
    submit('换个问题');
    await act(async () => {
      stale.onReasoning?.('过期增量');
      stale.onDelta?.('过期回答');
      stale.onUsage?.({ promptTokens: 123, completionTokens: 321, totalTokens: 444 });
      first.finish({ text: '过期回答', sources: [] });
    });
    expect(screen.queryByText('过期回答')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /合计 444 Token/ })).not.toBeInTheDocument();
    expect(added).not.toHaveBeenCalled();
    await act(async () => { second.finish({ text: '有效回答', sources: [] }); });
    expect(screen.getByText('有效回答')).toBeInTheDocument();
    expect(added).toHaveBeenCalledOnce();
    ai.dispose();
  });

  it('keeps reasoning from a non-streaming reply without inventing a thinking duration', async () => {
    const { ai, added, ConnectedDrawer } = await setup();
    const pending = mockRequest(ai);
    vi.useFakeTimers();
    render(<ConnectedDrawer />);
    submit('非流式问题');
    act(() => pending.callbacks().onReasoning?.('一次返回的思考'));
    act(() => vi.advanceTimersByTime(200));
    await act(async () => { pending.finish({ text: '一次返回的回答', sources: [] }); });
    expect(added.mock.calls[0][0].answer).toMatchObject({ reasoning: '一次返回的思考', thinkingDurationMs: undefined });
    expect(screen.getByText('模型思考过程')).toBeInTheDocument();
    expect(screen.queryByText(/已思考/)).not.toBeInTheDocument();
    ai.dispose();
  });
});
