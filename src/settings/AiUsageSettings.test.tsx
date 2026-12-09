import {invoke} from '@tauri-apps/api/core';
import {save} from '@tauri-apps/plugin-dialog';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {aiUsageApi, type AiUsageLog, type AiUsageLogPage, type AiUsageSummary} from '../ai/aiUsageTracker';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {renderApp} from '../test/renderApp';
import {AiUsageSettings} from './AiUsageSettings';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));
vi.mock('@tauri-apps/plugin-dialog', () => ({save: vi.fn()}));
vi.mock('../platform/tauriRuntime', () => ({isTauriRuntimeAvailable: vi.fn(() => false)}));

const today = new Date().toISOString().slice(0, 10);
const totals = {
    requestCount: 0, successCount: 0, errorCount: 0, cancelledCount: 0,
    promptTokens: 0, completionTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 0,
    estimatedCount: 0, avgLatencyMs: 0,
};
const empty: AiUsageSummary = {totals, daily: [], byScene: [], byModel: []};

const trace: AiUsageLog = {
    id: 2,
    createdAt: `${today}T14:08:22.000Z`,
    dayBucket: today,
    providerId: 'local',
    providerName: '本地模型',
    model: 'chat-v2',
    scene: 'reader_chat',
    status: 'error',
    promptTokens: 1_800,
    completionTokens: 200,
    reasoningTokens: 100,
    cachedTokens: 900,
    totalTokens: 2_000,
    estimated: true,
    latencyMs: 380,
    errorSummary: 'timeout',
};
const secondTrace: AiUsageLog = {
    ...trace,
    id: 1,
    model: 'embedding-v3',
    scene: 'embedding',
    status: 'success',
    estimated: false
};

const populated: AiUsageSummary = {
    totals: {
        ...totals,
        requestCount: 4,
        successCount: 2,
        errorCount: 1,
        cancelledCount: 1,
        promptTokens: 100_000,
        completionTokens: 28_400,
        reasoningTokens: 8_000,
        cachedTokens: 30_000,
        totalTokens: 128_400,
        estimatedCount: 1,
        avgLatencyMs: 1_420,
    },
    daily: [{
        day: today,
        promptTokens: 100_000,
        completionTokens: 28_400,
        reasoningTokens: 8_000,
        totalTokens: 128_400,
        requestCount: 4,
    }],
    byScene: [
        {
            scene: 'reader_chat',
            requestCount: 2,
            totalTokens: 96_300,
            promptTokens: 70_000,
            completionTokens: 26_300,
            avgLatencyMs: 1_420
        },
        {
            scene: 'embedding',
            requestCount: 2,
            totalTokens: 32_100,
            promptTokens: 30_000,
            completionTokens: 2_100,
            avgLatencyMs: 1_420
        },
    ],
    byModel: [{
        providerName: '本地模型',
        model: 'chat-v2',
        requestCount: 4,
        totalTokens: 128_400,
        avgLatencyMs: 1_420,
        errorCount: 1
    }],
};

function makePage(items: AiUsageLog[], overrides: Partial<AiUsageLogPage> = {}): AiUsageLogPage {
    return {
        items, total: items.length, offset: 0, limit: 50, hasMore: false,
        snapshotMaxId: Math.max(0, ...items.map(({id}) => id)), ...overrides,
    };
}

function setup(summary = empty, rows: AiUsageLog[] = []) {
    const api = {
        summary: vi.fn<typeof aiUsageApi.summary>().mockResolvedValue(summary),
        list: vi.fn<typeof aiUsageApi.list>().mockResolvedValue(makePage(rows)),
        clear: vi.fn<typeof aiUsageApi.clear>().mockResolvedValue(rows.length),
    };
    return {...renderApp(<AiUsageSettings api={api}/>), api};
}

function readBlob(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
    });
}

afterEach(() => {
    vi.mocked(isTauriRuntimeAvailable).mockReturnValue(false);
    vi.restoreAllMocks();
    vi.mocked(invoke).mockReset();
    vi.mocked(save).mockReset();
});

describe('AI usage settings', () => {
    it('shows empty states without presenting a success percentage or latency for zero calls', async () => {
        setup();
        expect(await screen.findByText('所选范围内暂无调用记录')).toBeInTheDocument();
        expect(await screen.findByText('当前筛选下暂无调用明细')).toBeInTheDocument();
        expect(screen.getByText('成功率 —')).toBeInTheDocument();
        expect(screen.queryByRole('group', {name: '每日 Token 堆叠柱状图'})).not.toBeInTheDocument();
    });

    it('renders aggregate cards, a focusable stacked day, model and scene distributions, and trace details', async () => {
        setup(populated, [trace]);
        const metrics = within(await screen.findByLabelText('AI 用量概览'));
        expect(metrics.getByText('~128.4k')).toBeInTheDocument();
        expect(metrics.getByText('~ 含 1 次估算')).toBeInTheDocument();
        expect(metrics.getByText('缓存命中率 30%')).toBeInTheDocument();
        expect(metrics.getByText('成功率 50%')).toBeInTheDocument();
        expect(metrics.getByText('1.42s')).toBeInTheDocument();

        const graph = within(screen.getByRole('group', {name: '每日 Token 堆叠柱状图'}));
        const day = graph.getByRole('img', {name: /输出（不含思考） 20,400.*思考 8,000/});
        expect(day).toHaveAttribute('tabindex', '0');
        expect(day.querySelectorAll('rect[data-series]')).toHaveLength(3);
        fireEvent.focus(day);
        expect(screen.getByRole('tooltip')).toHaveTextContent(`${today} UTC`);
        fireEvent.blur(day);
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        fireEvent.mouseEnter(day);
        expect(screen.getByRole('tooltip')).toHaveTextContent('总计 128,400 Token · 4 次');
        expect(screen.getByRole('meter', {name: '阅读抽屉 Token 占比'})).toHaveAttribute('aria-valuenow', '75');
        expect(within(screen.getByRole('region', {name: '按模型分布'})).getByText('chat-v2')).toBeInTheDocument();

        const table = within(await screen.findByRole('table', {name: '调用明细'}));
        expect(table.getByText('~2,000')).toBeInTheDocument();
        expect(table.getByText('380ms')).toBeInTheDocument();
        expect(table.getByText('请求超时')).toBeInTheDocument();
    });

    it('reloads with the chosen range and scene and discards a slow result from the previous range', async () => {
        const {api} = setup();
        await screen.findByText('所选范围内暂无调用记录');
        let finish!: (value: AiUsageSummary) => void;
        api.summary.mockImplementationOnce(() => new Promise((resolve) => {
            finish = resolve;
        }));
        fireEvent.click(screen.getByRole('button', {name: '今日'}));
        await waitFor(() => expect(api.summary).toHaveBeenLastCalledWith({range: 'today'}));
        fireEvent.click(screen.getByRole('button', {name: '近 30 天'}));
        fireEvent.change(screen.getByRole('combobox', {name: '业务场景'}), {target: {value: 'embedding'}});
        await waitFor(() => {
            expect(api.summary).toHaveBeenLastCalledWith({range: '30d', scene: 'embedding'});
            expect(api.list).toHaveBeenLastCalledWith({range: '30d', scene: 'embedding', limit: 50, offset: 0});
        });
        await act(async () => {
            finish(populated);
        });
        expect(screen.queryByText('~128.4k')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '刷新'}));
        await waitFor(() => expect(api.summary).toHaveBeenCalledTimes(5));
    });

    it('appends more traces and applies status and model search without changing aggregate metrics', async () => {
        const {api} = setup(populated);
        api.list.mockResolvedValueOnce(makePage([trace], {total: 2, hasMore: true}));
        await screen.findByText('已显示 1 / 2 条');
        api.list.mockResolvedValueOnce(makePage([secondTrace], {total: 2, offset: 1}));
        fireEvent.click(screen.getByRole('button', {name: '加载更多'}));
        await screen.findByText('已显示 2 / 2 条');
        expect(screen.getByText('embedding-v3')).toBeInTheDocument();
        api.list.mockResolvedValueOnce(makePage([trace]));
        fireEvent.change(screen.getByRole('combobox', {name: '调用状态'}), {target: {value: 'error'}});
        await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({
            range: '7d',
            status: 'error',
            limit: 50,
            offset: 0
        }));
        api.list.mockResolvedValueOnce(makePage([trace]));
        fireEvent.change(screen.getByRole('searchbox', {name: '搜索厂商或模型'}), {target: {value: 'chat-v2'}});
        await waitFor(() => expect(api.list).toHaveBeenLastCalledWith({
            range: '7d',
            status: 'error',
            search: 'chat-v2',
            limit: 50,
            offset: 0
        }));
        expect(screen.queryByText('embedding-v3')).not.toBeInTheDocument();
        expect(api.summary).toHaveBeenCalledOnce();
    });

    it('refreshes after ledger writes while visible and waits when the workspace is hidden', async () => {
        const {api, rerender} = setup();
        await screen.findByText('所选范围内暂无调用记录');
        api.summary.mockResolvedValueOnce(populated);
        await act(async () => {
            await aiUsageApi.record(trace);
        });
        expect(await screen.findByText('~128.4k')).toBeInTheDocument();

        rerender(<AiUsageSettings api={api} active={false}/>);
        await act(async () => {
            await aiUsageApi.record(secondTrace);
        });
        expect(api.summary).toHaveBeenCalledTimes(2);
        rerender(<AiUsageSettings api={api} active/>);
        await waitFor(() => expect(api.summary).toHaveBeenCalledTimes(3));
        await act(async () => {
            await aiUsageApi.clear();
        });
    });

    it('preserves expanded trace pages while live writes update summary data until the trace snapshot is refreshed', async () => {
        const {api} = setup();
        api.list.mockResolvedValueOnce(makePage([trace], {total: 2, hasMore: true}));
        await screen.findByText('已显示 1 / 2 条');
        api.list.mockResolvedValueOnce(makePage([secondTrace], {total: 2, offset: 1, snapshotMaxId: 2}));
        fireEvent.click(screen.getByRole('button', {name: '加载更多'}));
        await screen.findByText('已显示 2 / 2 条');
        expect(api.list).toHaveBeenLastCalledWith({range: '7d', limit: 50, offset: 1, maxId: 2});

        api.summary.mockResolvedValue(populated);
        await act(async () => {
            await aiUsageApi.record(trace);
        });
        expect(await screen.findByText('调用记录有更新')).toBeInTheDocument();
        expect(screen.getByText('~128.4k')).toBeInTheDocument();
        expect(screen.getByText('embedding-v3')).toBeInTheDocument();
        expect(api.list).toHaveBeenCalledTimes(2);

        const latest = {...trace, id: 3, model: 'later-chat'};
        api.list.mockResolvedValueOnce(makePage([latest, trace], {total: 3, hasMore: true}));
        fireEvent.click(screen.getByRole('button', {name: '刷新明细'}));
        expect(await screen.findByText('later-chat')).toBeInTheDocument();
        expect(screen.queryByText('调用记录有更新')).not.toBeInTheDocument();
        expect(api.list).toHaveBeenLastCalledWith({range: '7d', limit: 50, offset: 0});
    });

    it('clears the whole ledger only after explicit confirmation and refreshes both views', async () => {
        const {api} = setup(populated, [trace, secondTrace]);
        await screen.findByText('已显示 2 / 2 条');
        fireEvent.click(screen.getByRole('button', {name: '清空记录'}));
        expect(screen.getByRole('group', {name: '清空调用记录确认'})).toHaveTextContent('所有时间与场景');
        expect(screen.getByRole('button', {name: '保留记录'})).toHaveFocus();
        fireEvent.click(screen.getByRole('button', {name: '保留记录'}));
        expect(api.clear).not.toHaveBeenCalled();
        expect(screen.getByRole('button', {name: '清空记录'})).toHaveFocus();

        api.summary.mockResolvedValue(empty);
        api.list.mockResolvedValue(makePage([]));
        fireEvent.click(screen.getByRole('button', {name: '清空记录'}));
        fireEvent.click(screen.getByRole('button', {name: '确认清空'}));
        expect(await screen.findByText('已清空 2 条调用记录。')).toBeInTheDocument();
        expect(api.clear).toHaveBeenCalledExactlyOnceWith();
        expect(await screen.findByText('所选范围内暂无调用记录')).toBeInTheDocument();
        expect(await screen.findByText('当前筛选下暂无调用明细')).toBeInTheDocument();
    });

    it.each(['JSON', 'CSV'] as const)('exports all matching pages as %s and keeps unclassified errors out of the file', async (format) => {
        const {api} = setup();
        await screen.findByText('所选范围内暂无调用记录');
        fireEvent.change(screen.getByRole('combobox', {name: '调用状态'}), {target: {value: 'error'}});
        await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({status: 'error'})));
        const sample = {...trace, providerName: '=unsafe', errorSummary: 'secret text that must never be exported'};
        const concurrent = {...trace, id: 3, model: 'concurrent-write'};
        const matched = [concurrent, sample, {...secondTrace, status: 'error' as const}];
        api.list.mockResolvedValueOnce(makePage([sample], {limit: 200, total: 2, hasMore: true}))
            .mockImplementationOnce(async ({maxId, offset}) => {
                const snapshot = maxId === undefined ? matched : matched.filter(({id}) => id <= maxId);
                return makePage(snapshot.slice(offset), {
                    total: snapshot.length,
                    limit: 200,
                    offset,
                    snapshotMaxId: snapshot[0].id
                });
            });
        const blob = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-export');
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const links: string[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            links.push(this.download);
        });
        fireEvent.click(screen.getByRole('button', {name: `导出 ${format}`}));
        expect(await screen.findByText('已导出 2 条调用记录。')).toBeInTheDocument();
        expect(api.list.mock.calls.slice(-2)).toEqual([
            [{range: '7d', status: 'error', limit: 200, offset: 0}],
            [{range: '7d', status: 'error', limit: 200, offset: 1, maxId: 2}],
        ]);
        const file = await readBlob(blob.mock.calls[0][0] as Blob);
        expect(file).toContain('embedding-v3');
        expect(file).toContain('chat-v2');
        expect(file).not.toContain('secret text');
        expect(file).not.toContain('concurrent-write');
        if (format === 'CSV') expect(file).toContain('"\'=unsafe"');
        else expect(JSON.parse(file)).toHaveLength(2);
        expect(links).toEqual([`smartreader-ai-usage-${today}.${format.toLowerCase()}`]);
        await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:test-export'));
    });

    it('uses the scoped native save pipeline in the desktop app', async () => {
        const {api} = setup(populated, [trace]);
        await screen.findByText('已显示 1 / 1 条');
        vi.mocked(isTauriRuntimeAvailable).mockReturnValue(true);
        vi.mocked(save).mockResolvedValueOnce('/tmp/ai-usage.json');
        vi.mocked(invoke).mockResolvedValueOnce(42);
        api.list.mockResolvedValueOnce(makePage([trace]));
        fireEvent.click(screen.getByRole('button', {name: '导出 JSON'}));
        expect(await screen.findByText('已导出 1 条调用记录。')).toBeInTheDocument();
        expect(save).toHaveBeenCalledWith(expect.objectContaining({
            filters: [{name: 'JSON', extensions: ['json']}],
        }));
        expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
            'begin_notes_export', 'write_notes_export', 'flush_notes_export', 'finish_notes_export', 'release_notes_export',
        ]);
        expect(vi.mocked(invoke).mock.calls[1][2]).toEqual({headers: {'x-smartreader-export': '42'}});
    });
});
