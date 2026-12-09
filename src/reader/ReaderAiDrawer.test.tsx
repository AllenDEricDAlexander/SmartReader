import {webcrypto} from 'node:crypto';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {AiService, type ReaderAiAnswer} from '../ai/aiService';
import type {streamCompletion} from '../ai/openAiClient';
import type {DocumentSession} from '../documents/documentModels';
import {createReadingHistory} from '../documents/readingHistory';
import {type AiProviderProfile, emptyLibrary, type LibrarySnapshot} from '../library/libraryModels';
import {LibraryService} from '../library/libraryService';
import type {LibraryStorage, LibraryStorageRecord} from '../library/libraryStorage';
import {ReaderAiDrawer, type ReaderAiTurn} from './ReaderAiDrawer';

const session: DocumentSession = {
    id: 'first',
    documentKey: 'desktop:/papers/first.pdf',
    title: 'first.pdf',
    source: {kind: 'desktop-path', path: '/papers/first.pdf', name: 'first.pdf'},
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

function memoryStorage(initial?: LibrarySnapshot) {
    let data = initial ?? null;
    let revision = 0;
    const load = vi.fn<LibraryStorage['load']>(async () => ({revision, data: structuredClone(data)}));
    return {
        load,
        commit: async (expected: number, next: LibrarySnapshot) => {
            if (expected !== revision) throw new Error('conflict');
            data = structuredClone(next);
            return ++revision;
        },
        readFile: async () => new Uint8Array(),
    };
}

function drawerFor(library: LibraryService, ai: AiService) {
    const added = vi.fn<(turn: ReaderAiTurn) => void>();
    const onJumpToPage = vi.fn();
    const onOpenSettings = vi.fn();
    const onOpenUsage = vi.fn();
    const readPageText = vi.fn(async (page: number) => `Evidence from PDF page ${page}.`);
    const props = {ai, library, session, readPageText, onJumpToPage, onOpenSettings, onOpenUsage, onClose: vi.fn()};

    function ConnectedDrawer() {
        const [turns, setTurns] = useState<ReaderAiTurn[]>([]);
        return <ReaderAiDrawer {...props} turns={turns} onAddTurn={(turn) => {
            added(turn);
            setTurns((current) => [...current, turn]);
        }} onClear={() => setTurns([])}/>;
    }

    return {ai, added, onJumpToPage, onOpenSettings, onOpenUsage, readPageText, ConnectedDrawer};
}

const profile = {name: '测试厂商', baseUrl: 'https://example.test/v1', model: 'paper-model'};

async function setup() {
    const library = new LibraryService(memoryStorage());
    const ai = new AiService(library);
    await ai.saveProvider(profile, 'fixture-key');
    return drawerFor(library, ai);
}

function openFromDisk(storage: LibraryStorage) {
    const library = new LibraryService(storage);
    const streaming = vi.fn<typeof streamCompletion>(async (_provider, _key, _messages, options) => {
        options?.onDelta?.('阅读回答 [S1]');
        return '阅读回答 [S1]';
    });
    const ai = new AiService(library, undefined, undefined, streaming);
    return {...drawerFor(library, ai), library, streaming};
}

function snapshotWithProviders(activeProviderId: string | null, providers: AiProviderProfile[]): LibrarySnapshot {
    return {...emptyLibrary(), ai: {providers, activeProviderId, autoEnrich: false}};
}

function submit(question: string) {
    fireEvent.change(screen.getByRole('textbox', {name: '阅读问题'}), {target: {value: question}});
    fireEvent.click(screen.getByRole('button', {name: '发送问题'}));
}

function mockRequest(ai: AiService) {
    let callbacks!: Parameters<AiService['askAboutDocument']>[1];
    let finish!: (answer: ReaderAiAnswer) => void;
    const request = vi.spyOn(ai, 'askAboutDocument').mockImplementationOnce((_question, options) => {
        callbacks = options;
        return new Promise((resolve) => {
            finish = resolve;
        });
    });
    return {request, callbacks: () => callbacks, finish: (answer: ReaderAiAnswer) => finish(answer)};
}

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.useRealTimers());

describe('ReaderAiDrawer', () => {
    it.each([null, 'locked'])('initializes a cold library and uses a remembered key when the active provider is %s', async (activeProviderId) => {
        const providers: AiProviderProfile[] = [
            {
                ...profile,
                id: 'locked',
                savedKey: {salt: 'fixture-salt', encrypted: {iv: 'fixture-iv', data: 'fixture-data'}}
            },
            {...profile, id: 'remembered', name: '本机厂商', savedKey: null, storedKey: 'remembered-key'},
        ];
        let resolveLoad!: (data: LibraryStorageRecord) => void;
        const storage = memoryStorage(snapshotWithProviders(activeProviderId, providers));
        storage.load.mockImplementationOnce(() => new Promise((resolve) => {
            resolveLoad = resolve;
        }));
        const {ai, library, ConnectedDrawer, streaming} = openFromDisk(storage);
        const initialize = vi.spyOn(library, 'initialize');
        try {
            render(<ConnectedDrawer/>);
            expect(initialize).toHaveBeenCalledOnce();
            expect(screen.getByRole('status')).toHaveTextContent('正在加载 AI 设置');
            expect(screen.getByRole('textbox', {name: '阅读问题'})).toBeDisabled();
            await act(async () => resolveLoad({revision: 0, data: snapshotWithProviders(activeProviderId, providers)}));
            expect(screen.getByRole('button', {name: /切换阅读模型，本机厂商 · paper-model，密钥就绪/})).toBeEnabled();
            submit('请解释当前 PDF 页');
            expect(await screen.findByRole('button', {name: 'S1 第 2 页'})).toBeInTheDocument();
            expect(streaming.mock.calls[0].slice(0, 2)).toEqual([expect.objectContaining({
                id: 'remembered',
                model: 'paper-model'
            }), 'remembered-key']);
        } finally {
            ai.dispose();
        }
    });

    it('shows a library read error with recovery, and directs an empty library to AI settings', async () => {
        const storage = memoryStorage();
        storage.load.mockRejectedValueOnce(new Error('测试库暂不可读取'));
        const {ai, ConnectedDrawer, onOpenSettings} = openFromDisk(storage);
        try {
            render(<ConnectedDrawer/>);
            expect(await screen.findByRole('alert')).toHaveTextContent('测试库暂不可读取');
            expect(screen.getByRole('button', {name: '发送问题'})).toBeDisabled();
            fireEvent.click(screen.getByRole('button', {name: '重试加载'}));
            fireEvent.click(await screen.findByRole('button', {name: '前往 AI 设置添加厂商'}));
            expect(onOpenSettings).toHaveBeenCalledOnce();
            expect(storage.load).toHaveBeenCalledTimes(2);
        } finally {
            ai.dispose();
        }
    });

    it('sends a reading question directly to a local provider without an API key', async () => {
        const storage = memoryStorage(snapshotWithProviders('local', [{
            ...profile, id: 'local', name: '本地模型', baseUrl: 'http://127.0.0.1:11434/v1', savedKey: null,
        }]));
        const {ai, ConnectedDrawer, streaming} = openFromDisk(storage);
        try {
            render(<ConnectedDrawer/>);
            expect(await screen.findByText('无鉴权直连')).toBeVisible();
            expect(screen.getByRole('textbox', {name: '阅读问题'})).toBeEnabled();
            expect(screen.queryByRole('button', {name: '解锁密钥'})).not.toBeInTheDocument();
            submit('请解释当前 PDF 页');
            expect(await screen.findByRole('button', {name: 'S1 第 2 页'})).toBeInTheDocument();
            expect(streaming).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({id: 'local', model: 'paper-model'}), '', expect.any(Array), expect.any(Object),
            );
        } finally {
            ai.dispose();
        }
    });

    it('unlocks a saved key in the drawer after a wrong password and sends without visiting settings', async () => {
        const storage = memoryStorage();
        const writer = new AiService(new LibraryService(storage));
        const provider = await writer.saveProvider(profile, 'vault-key', 'drawer-test-password');
        writer.dispose();
        const {ai, ConnectedDrawer, streaming} = openFromDisk(storage);
        const unlockSavedKey = vi.spyOn(ai, 'unlockSavedKey');
        try {
            render(<ConnectedDrawer/>);
            const password = await screen.findByLabelText('密钥密码');
            expect(screen.getByRole('textbox', {name: '阅读问题'})).toBeDisabled();
            fireEvent.change(password, {target: {value: 'wrong-password'}});
            fireEvent.click(screen.getByRole('button', {name: '解锁密钥'}));
            expect(await screen.findByRole('alert')).toHaveTextContent(/密码不正确|无法解密/);
            expect(password).toHaveValue('');
            expect(screen.getByRole('textbox', {name: '阅读问题'})).toBeDisabled();

            fireEvent.change(password, {target: {value: 'drawer-test-password'}});
            fireEvent.click(screen.getByRole('button', {name: '解锁密钥'}));
            await waitFor(() => expect(screen.getByRole('textbox', {name: '阅读问题'})).toBeEnabled());
            expect(unlockSavedKey).toHaveBeenLastCalledWith(provider.id, 'drawer-test-password');
            expect(screen.queryByLabelText('密钥密码')).not.toBeInTheDocument();
            submit('读当前页');
            expect(await screen.findByRole('button', {name: 'S1 第 2 页'})).toBeInTheDocument();
            expect(streaming.mock.calls[0][1]).toBe('vault-key');
        } finally {
            ai.dispose();
        }
    });

    it('switches provider and model locally and sends the selected pair with a full-document starter', async () => {
        const storage = memoryStorage(snapshotWithProviders('first-provider', [
            {...profile, id: 'first-provider', storedKey: 'first-key', savedKey: null},
            {
                ...profile,
                id: 'second-provider',
                name: '第二厂商',
                model: 'default',
                models: ['default', 'alternate'],
                savedKey: null
            },
        ]));
        const {ai, library, ConnectedDrawer, streaming, readPageText} = openFromDisk(storage);
        const request = vi.spyOn(ai, 'askAboutDocument');
        try {
            render(<ConnectedDrawer/>);
            const picker = await screen.findByRole('button', {name: /切换阅读模型，测试厂商/});
            fireEvent.click(picker);
            expect(screen.getByRole('option', {name: '第二厂商 · 无鉴权直连'})).toBeInTheDocument();
            fireEvent.change(screen.getByRole('combobox', {name: '阅读厂商'}), {target: {value: 'second-provider'}});
            fireEvent.change(screen.getByRole('combobox', {name: '阅读模型'}), {target: {value: 'alternate'}});
            expect(screen.getByRole('button', {name: /切换阅读模型，第二厂商 · alternate，无鉴权直连/})).toHaveAttribute('aria-expanded', 'false');
            expect(library.getView().snapshot.ai.activeProviderId).toBe('first-provider');

            const scope = within(screen.getByRole('group', {name: '提问范围'}));
            expect(scope.getByRole('button', {name: '当前页 · P.2'})).toHaveAttribute('aria-pressed', 'true');
            fireEvent.click(scope.getByRole('button', {name: '全文'}));
            expect(scope.getByRole('button', {name: '全文'})).toHaveAttribute('aria-pressed', 'true');
            fireEvent.click(screen.getByRole('button', {name: '总结当前页'}));
            expect(scope.getByRole('button', {name: '当前页 · P.2'})).toHaveAttribute('aria-pressed', 'true');
            fireEvent.click(screen.getByRole('button', {name: '提炼核心方法与结论'}));
            const question = screen.getByRole('textbox', {name: '阅读问题'});
            expect(question).toHaveValue('请提炼这份文档的核心方法、主要结论及其依据。');
            expect(question).toHaveFocus();
            expect(scope.getByRole('button', {name: '全文'})).toHaveAttribute('aria-pressed', 'true');
            fireEvent.keyDown(question, {key: 'Enter', shiftKey: true});
            expect(request).not.toHaveBeenCalled();
            fireEvent.keyDown(question, {key: 'Enter'});
            expect(await screen.findByRole('button', {name: 'S1 第 2 页'})).toBeInTheDocument();
            expect(request).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                providerId: 'second-provider', model: 'alternate', scope: 'document', currentPage: 2,
            }));
            expect(streaming.mock.calls[0].slice(0, 2)).toEqual([expect.objectContaining({
                id: 'second-provider',
                model: 'alternate'
            }), '']);
            expect(readPageText.mock.calls.flat()).toEqual([1, 2, 3]);
        } finally {
            ai.dispose();
        }
    });

    it('streams reasoning, freezes on answer text, and keeps usage, timing and citations with the completed turn', async () => {
        const {ai, added, onJumpToPage, onOpenUsage, ConnectedDrawer} = await setup();
        const pending = mockRequest(ai);
        vi.useFakeTimers();
        await act(async () => {
            render(<ConnectedDrawer/>);
        });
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
        const usage = {promptTokens: 1200, completionTokens: 80, totalTokens: 1280, reasoningTokens: 12};
        act(() => pending.callbacks().onUsage?.(usage));
        expect(screen.getByRole('group', {name: /输入 1,200 Token/})).toHaveTextContent('1.2k');
        expect(screen.queryByRole('button', {name: '复制回答'})).not.toBeInTheDocument();

        const answer = {text: '第二页的结论 [S1]', sources: [{label: 'S1', page: 2, excerpt: '支持结论的证据'}]};
        await act(async () => {
            pending.finish(answer);
        });
        expect(added).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            answer: expect.objectContaining({reasoning: '检查第二页的证据', thinkingDurationMs: 2400, usage}),
        }));
        expect(screen.getByText('已思考 2.4s').closest('details')).toBe(details);
        expect(details.open).toBe(true);
        expect(screen.getByRole('button', {name: '复制回答'})).toBeEnabled();
        expect(screen.getByLabelText('本次对话合计 1,280 Token')).toHaveTextContent('1.3k Token');
        fireEvent.click(screen.getByRole('button', {name: '查看 AI 用量与可观测'}));
        expect(onOpenUsage).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', {name: 'S1 第 2 页'}));
        expect(onJumpToPage).toHaveBeenCalledExactlyOnceWith(2);
        ai.dispose();
    });

    it('ignores reasoning and usage from a stopped request when the user sends another question', async () => {
        const {ai, added, ConnectedDrawer} = await setup();
        const first = mockRequest(ai);
        render(<ConnectedDrawer/>);
        submit('先问这个');
        const stale = first.callbacks();
        act(() => stale.onReasoning?.('已停止的思考'));
        fireEvent.click(screen.getByRole('button', {name: '停止回答'}));
        expect(stale.signal.aborted).toBe(true);
        expect(screen.getByRole('textbox', {name: '阅读问题'})).toHaveValue('先问这个');
        const second = mockRequest(ai);
        submit('换个问题');
        await act(async () => {
            stale.onReasoning?.('过期增量');
            stale.onDelta?.('过期回答');
            stale.onUsage?.({promptTokens: 123, completionTokens: 321, totalTokens: 444});
            first.finish({text: '过期回答', sources: []});
        });
        expect(screen.queryByText('过期回答')).not.toBeInTheDocument();
        expect(screen.queryByRole('group', {name: /合计 444 Token/})).not.toBeInTheDocument();
        expect(added).not.toHaveBeenCalled();
        await act(async () => {
            second.finish({text: '有效回答', sources: []});
        });
        expect(screen.getByText('有效回答')).toBeInTheDocument();
        expect(added).toHaveBeenCalledOnce();
        ai.dispose();
    });

    it('keeps reasoning from a non-streaming reply without inventing a thinking duration', async () => {
        const {ai, added, ConnectedDrawer} = await setup();
        const pending = mockRequest(ai);
        vi.useFakeTimers();
        render(<ConnectedDrawer/>);
        submit('非流式问题');
        act(() => pending.callbacks().onReasoning?.('一次返回的思考'));
        act(() => vi.advanceTimersByTime(200));
        await act(async () => {
            pending.finish({text: '一次返回的回答', sources: []});
        });
        expect(added.mock.calls[0][0].answer).toMatchObject({
            reasoning: '一次返回的思考',
            thinkingDurationMs: undefined
        });
        expect(screen.getByText('模型思考过程')).toBeInTheDocument();
        expect(screen.queryByText(/已思考/)).not.toBeInTheDocument();
        ai.dispose();
    });
});
