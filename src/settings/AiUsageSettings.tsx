import {Activity, ArrowDownToLine, ChartNoAxesCombined, Clock3, Cpu, RotateCw, Trash2} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {save} from '@tauri-apps/plugin-dialog';
import {formatTokenCount} from '../ai/AiTokenUsage';
import {
    aiUsageApi,
    type AiUsageDay,
    type AiUsageLog,
    type AiUsageLogQuery,
    type AiUsageQuery,
    type AiUsageRange,
    type AiUsageScene,
    type AiUsageStatus,
    type AiUsageSummary,
    subscribeAiUsage,
} from '../ai/aiUsageTracker';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {SettingsBadge, SettingsGroup} from './SettingsPrimitives';
import './aiUsageSettings.css';

type UsageApi = Pick<typeof aiUsageApi, 'summary' | 'list' | 'clear'>;
type ExportFormat = 'json' | 'csv';

const PAGE_SIZE = 50;
const EXPORT_PAGE_SIZE = 200;
const ranges: Record<AiUsageRange, string> = {today: '今日', '7d': '近 7 天', '30d': '近 30 天', all: '全部'};
const sceneLabels: Record<AiUsageScene, string> = {
    library_chat: '文献问答',
    direct_chat: '模型直答',
    reader_chat: '阅读抽屉',
    enrich: '自动补全',
    embedding: '向量检索',
    hypergraph: '超图抽取',
    rerank: '重排',
    probe: '连接测试',
};
const statusLabels: Record<AiUsageStatus, string> = {success: '成功', error: '失败', cancelled: '取消'};
const errorLabels = new Map([
    ['cancelled', '请求取消'],
    ['timeout', '请求超时'],
    ['unauthorized', '鉴权失败'],
    ['forbidden', '访问受限'],
    ['rate_limit', '请求限流'],
    ['network', '网络异常'],
    ['invalid_request', '请求无效'],
    ['invalid_response', '响应无效'],
    ['request_failed', '请求失败'],
]);
const numbers = new Intl.NumberFormat('zh-CN');
const percentages = new Intl.NumberFormat('zh-CN', {style: 'percent', maximumFractionDigits: 1});

function percent(part: number, total: number) {
    return total ? percentages.format(part / total) : '—';
}

function latency(ms: number) {
    return ms < 1_000 ? `${Math.round(ms)}ms` : `${(ms / 1_000).toFixed(2)}s`;
}

type UsageRead<T> = { value?: T; pending: boolean; failed?: boolean };

function useUsageRead<T>(load: () => Promise<T>, revision: number, active: boolean): UsageRead<T> {
    const [result, setResult] = useState<UsageRead<T> & { load: typeof load }>();
    useEffect(() => {
        if (!active) return;
        let obsolete = false;
        setResult((previous) => ({load, pending: true, value: previous?.load === load ? previous.value : undefined}));
        void Promise.resolve().then(load).then(
            (value) => {
                if (!obsolete) setResult({load, value, pending: false});
            },
            () => {
                if (!obsolete) setResult((previous) => ({
                    load, pending: false, failed: true, value: previous?.load === load ? previous.value : undefined,
                }));
            },
        );
        return () => {
            obsolete = true;
        };
    }, [load, revision, active]);
    return result?.load === load ? result : {pending: active};
}

export function AiUsageSettings({active = true, api = aiUsageApi}: { active?: boolean; api?: UsageApi }) {
    const [range, setRange] = useState<AiUsageRange>('7d');
    const [scene, setScene] = useState<AiUsageScene | ''>('');
    const [status, setStatus] = useState<AiUsageStatus | ''>('');
    const [search, setSearch] = useState('');
    const [revision, setRevision] = useState(0);
    const [liveRevision, setLiveRevision] = useState(0);
    const [confirmClear, setConfirmClear] = useState(false);
    const [operation, setOperation] = useState<ExportFormat | 'clear'>();
    const [message, setMessage] = useState<{ text: string; error?: boolean }>();
    const operationRef = useRef<AbortController | null>(null);
    const mounted = useRef(false);
    const cancelClearRef = useRef<HTMLButtonElement>(null);
    const clearRef = useRef<HTMLButtonElement>(null);

    const query = useMemo<AiUsageQuery>(() => ({range, ...(scene ? {scene} : {})}), [range, scene]);
    const traceQuery = useMemo<AiUsageLogQuery>(() => ({
        ...query, ...(status ? {status} : {}), ...(search.trim() ? {search: search.trim()} : {}),
    }), [query, status, search]);
    const refresh = useCallback(() => setRevision((value) => value + 1), []);
    const loadSummary = useCallback(() => api.summary(query), [api, query]);
    const summary = useUsageRead(loadSummary, revision + liveRevision, active);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            operationRef.current?.abort();
        };
    }, []);

    useEffect(() => {
        if (!active) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const unsubscribe = subscribeAiUsage(() => {
            // Batch the many requests generated while a knowledge base is indexed.
            if (timer !== undefined) return;
            timer = setTimeout(() => {
                timer = undefined;
                setLiveRevision((value) => value + 1);
            }, 180);
        });
        return () => {
            if (timer !== undefined) clearTimeout(timer);
            unsubscribe();
        };
    }, [active]);

    useEffect(() => {
        if (confirmClear) cancelClearRef.current?.focus();
    }, [confirmClear]);

    function cancelClear() {
        setConfirmClear(false);
        clearRef.current?.focus();
    }

    async function perform(kind: ExportFormat | 'clear') {
        if (operationRef.current) return;
        const controller = new AbortController();
        operationRef.current = controller;
        setOperation(kind);
        setMessage(undefined);
        try {
            if (kind === 'clear') {
                const count = await api.clear();
                if (!mounted.current) return;
                setConfirmClear(false);
                setMessage({text: `已清空 ${numbers.format(count)} 条调用记录。`});
                refresh();
            } else {
                const entries = await readExportRows(api, traceQuery, controller.signal);
                if (!entries.length) {
                    setMessage({text: '当前筛选下没有可导出的调用记录。'});
                } else if (await exportRows(kind, entries, controller.signal) && mounted.current) {
                    setMessage({text: `已导出 ${numbers.format(entries.length)} 条调用记录。`});
                }
            }
        } catch {
            if (mounted.current && !controller.signal.aborted) {
                setMessage({error: true, text: kind === 'clear' ? '无法清空调用记录，请重试。' : '导出未完成，请重试。'});
            }
        } finally {
            operationRef.current = null;
            if (mounted.current) {
                setOperation(undefined);
            }
        }
    }

    return (
        <div className="settings-page-stack settings-usage-page" aria-label="AI 用量与可观测">
            <div className="settings-usage-toolbar">
                <div className="settings-usage-filters">
                    <div className="settings-segmented" role="group" aria-label="时间范围">
                        {(Object.keys(ranges) as AiUsageRange[]).map((value) => (
                            <button key={value} type="button" aria-pressed={value === range}
                                    onClick={() => setRange(value)}>
                                {ranges[value]}
                            </button>
                        ))}
                    </div>
                    <select aria-label="业务场景" value={scene}
                            onChange={(event) => setScene(event.target.value as AiUsageScene | '')}>
                        <option value="">全部场景</option>
                        {Object.entries(sceneLabels).map(([value, label]) => <option key={value}
                                                                                     value={value}>{label}</option>)}
                    </select>
                </div>
                <div className="settings-usage-actions">
                    <button type="button" disabled={operation === 'clear'} onClick={refresh}>
                        <RotateCw size={13} aria-hidden="true"/> 刷新
                    </button>
                    <button type="button" disabled={Boolean(operation)} onClick={() => void perform('json')}>
                        <ArrowDownToLine size={13} aria-hidden="true"/> 导出 JSON
                    </button>
                    <button type="button" disabled={Boolean(operation)} onClick={() => void perform('csv')}>导出 CSV
                    </button>
                    <button ref={clearRef} className="settings-usage-danger" type="button" aria-expanded={confirmClear}
                            disabled={Boolean(operation)} onClick={() => setConfirmClear((open) => !open)}>
                        <Trash2 size={13} aria-hidden="true"/> 清空记录
                    </button>
                </div>
            </div>
            {confirmClear ? (
                <div className="settings-usage-confirm" role="group" aria-label="清空调用记录确认">
                    <div>
                        <strong>清空全部调用记录？</strong>
                        <p>所有时间与场景的用量记录都将被删除，此操作无法撤销。</p>
                    </div>
                    <div className="settings-usage-actions">
                        <button ref={cancelClearRef} type="button" disabled={Boolean(operation)}
                                onClick={cancelClear}>保留记录
                        </button>
                        <button className="settings-usage-danger" type="button" disabled={Boolean(operation)}
                                onClick={() => void perform('clear')}>
                            {operation === 'clear' ? '正在清空…' : '确认清空'}
                        </button>
                    </div>
                </div>
            ) : null}
            {operation === 'json' || operation === 'csv' ? (
                <div className="settings-usage-operation">
                    <span role="status">正在导出当前筛选下的调用记录…</span>
                    <button type="button" onClick={() => operationRef.current?.abort()}>取消导出</button>
                </div>
            ) : null}
            {message ? (
                <p className="settings-ai-feedback settings-usage-feedback"
                   data-tone={message.error ? 'error' : 'success'}
                   role={message.error ? 'alert' : 'status'}>
                    {message.text}
                </p>
            ) : null}
            {summary.failed ? (
                <p className="settings-ai-feedback settings-usage-feedback" data-tone="error" role="alert">
                    无法加载 AI 用量汇总，请刷新后重试。
                </p>
            ) : null}
            {summary.value ? (
                <>
                    <UsageMetrics totals={summary.value.totals}/>
                    <SettingsGroup title="每日消耗趋势"
                                   description="按 UTC 日期统计。图中输出部分不含单独展示的思考 Token。"
                                   action={summary.value.totals.estimatedCount ?
                                       <SettingsBadge>含估算</SettingsBadge> : undefined}>
                        <UsageChart days={summary.value.daily} range={range}/>
                    </SettingsGroup>
                    <UsageDistributions summary={summary.value}/>
                </>
            ) : summary.pending ? <p className="settings-usage-empty" role="status">正在加载 AI 用量…</p> : null}
            <UsageTraces api={api} active={active} revision={revision} liveRevision={liveRevision} query={traceQuery}
                         status={status} onStatus={setStatus} search={search} onSearch={setSearch}/>
        </div>
    );
}

function UsageMetrics({totals}: { totals: AiUsageSummary['totals'] }) {
    const hasEstimate = totals.estimatedCount > 0;
    const token = (value: number) => `${hasEstimate ? '~' : ''}${formatTokenCount(value)}`;
    return (
        <dl className="settings-usage-metrics" aria-label="AI 用量概览">
            <div>
                <dt><ChartNoAxesCombined size={14} aria-hidden="true"/>总 Token 消耗</dt>
                <dd><strong title={numbers.format(totals.totalTokens)}>{token(totals.totalTokens)}</strong></dd>
                <dd>输入 ↑ {token(totals.promptTokens)} · 输出 ↓ {token(totals.completionTokens)}</dd>
                {hasEstimate ? <dd className="settings-usage-estimate">~
                    含 {numbers.format(totals.estimatedCount)} 次估算</dd> : null}
            </div>
            <div>
                <dt><Cpu size={14} aria-hidden="true"/>思考与缓存</dt>
                <dd><strong
                    title={numbers.format(totals.reasoningTokens)}>{token(totals.reasoningTokens)}</strong><span>思考 Token</span>
                </dd>
                <dd>缓存命中率 {percent(totals.cachedTokens, totals.promptTokens)}</dd>
            </div>
            <div>
                <dt><Activity size={14} aria-hidden="true"/>调用次数</dt>
                <dd><strong>{numbers.format(totals.requestCount)}</strong><span>次</span></dd>
                <dd>成功率 {percent(totals.successCount, totals.requestCount)}</dd>
                <dd>
                    <SettingsBadge
                        tone={totals.errorCount ? 'warning' : 'neutral'}>{numbers.format(totals.errorCount)} 次失败</SettingsBadge>
                    {totals.cancelledCount ? <span>{numbers.format(totals.cancelledCount)} 次取消</span> : null}
                </dd>
            </div>
            <div>
                <dt><Clock3 size={14} aria-hidden="true"/>平均响应耗时</dt>
                <dd><strong>{totals.requestCount ? latency(totals.avgLatencyMs) : '—'}</strong></dd>
                <dd>按全部调用计算</dd>
            </div>
        </dl>
    );
}

const dayMs = 86_400_000;

function chartDays(days: AiUsageDay[], range: AiUsageRange) {
    if (range === 'all') return days;
    const count = {today: 1, '7d': 7, '30d': 30}[range];
    const lastDay = Date.parse(new Date().toISOString().slice(0, 10));
    const byDay = new Map(days.map((row) => [row.day, row]));
    return Array.from({length: count}, (_, index) => {
        const day = new Date(lastDay - dayMs * (count - 1 - index)).toISOString().slice(0, 10);
        return byDay.get(day) ?? {
            day,
            promptTokens: 0,
            completionTokens: 0,
            reasoningTokens: 0,
            totalTokens: 0,
            requestCount: 0
        };
    });
}

function chartSegments(day: AiUsageDay) {
    return [day.promptTokens, Math.max(0, day.completionTokens - day.reasoningTokens), day.reasoningTokens];
}

const segmentLabels = ['输入', '输出（不含思考）', '思考'];

function UsageChart({days, range}: { days: AiUsageDay[]; range: AiUsageRange }) {
    const [hover, setHover] = useState<string>();
    const [focus, setFocus] = useState<string>();
    if (!days.length) return <p className="settings-usage-empty">所选范围内暂无调用记录</p>;

    const rows = chartDays(days, range).map((day) => {
        const segments = chartSegments(day);
        return {day, segments, stack: segments.reduce((sum, part) => sum + part, 0)};
    });
    const maxValue = rows.reduce((max, row) => Math.max(max, row.stack), 0);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, maxValue / 4)));
    const step = Math.max(1, Math.ceil(maxValue / (4 * magnitude))) * magnitude;
    const width = Math.max(620, rows.length * 16 + 72);
    const left = 58;
    const right = width - 16;
    const base = 154;
    const plotHeight = 138;
    const slot = (right - left) / rows.length;
    const barWidth = Math.min(42, slot * 0.72);
    const labelEvery = Math.max(1, Math.ceil(64 / slot));
    const selected = rows.find(({day}) => day.day === (hover ?? focus));

    return (
        <div className="settings-usage-chart">
            <ul className="settings-usage-legend" aria-label="趋势图图例">
                {segmentLabels.map((label, index) => <li key={label}><i data-series={index} aria-hidden="true"/>{label}
                </li>)}
            </ul>
            <div className="settings-usage-chart-scroll">
                <svg role="group" aria-label="每日 Token 堆叠柱状图" viewBox={`0 0 ${width} 180`}
                     style={{minWidth: Math.max(440, rows.length * 16 + 72)}}>
                    {Array.from({length: 5}, (_, index) => {
                        const y = base - index * plotHeight / 4;
                        return (
                            <g key={index} className="settings-usage-chart-axis" aria-hidden="true">
                                <line x1={left} y1={y} x2={right} y2={y}/>
                                <text x={left - 9} y={y + 3} textAnchor="end">{formatTokenCount(index * step)}</text>
                            </g>
                        );
                    })}
                    {rows.map(({day, segments, stack}, index) => {
                        const center = left + slot * (index + 0.5);
                        const x = center - barWidth / 2;
                        const details = `${day.day}，${segments.map((part, at) => `${segmentLabels[at]} ${numbers.format(part)}`).join('，')}，总计 ${numbers.format(day.totalTokens)} Token`;
                        let y = base;
                        return (
                            <g key={day.day} className="settings-usage-chart-day" role="img" aria-label={details}
                               tabIndex={day.requestCount ? 0 : undefined} onMouseEnter={() => setHover(day.day)}
                               onMouseLeave={() => setHover(undefined)} onFocus={() => setFocus(day.day)}
                               onBlur={() => setFocus(undefined)}>
                                <rect className="settings-usage-chart-hit" x={center - slot / 2} y={base - plotHeight}
                                      width={slot} height={plotHeight}/>
                                {segments.map((part, at) => {
                                    const height = plotHeight * part / (4 * step);
                                    y -= height;
                                    return part ? <rect key={at} data-series={at} x={x} y={y} width={barWidth}
                                                        height={height}/> : null;
                                })}
                                {!stack &&
                                    <rect className="settings-usage-chart-zero" x={x} y={base - 1} width={barWidth}
                                          height={1}/>}
                                {(index % labelEvery === 0 || (index === rows.length - 1 && index % labelEvery === labelEvery - 1)) ? (
                                    <text x={center} y={base + 17} textAnchor="middle"
                                          aria-hidden="true">{day.day.slice(5)}</text>
                                ) : null}
                            </g>
                        );
                    })}
                </svg>
            </div>
            {selected ? (
                <div className="settings-usage-tooltip" role="tooltip">
                    <strong>{selected.day.day} UTC</strong>
                    {selected.segments.map((part, index) => <span
                        key={index}>{segmentLabels[index]} {numbers.format(part)}</span>)}
                    <span>总计 {numbers.format(selected.day.totalTokens)} Token · {numbers.format(selected.day.requestCount)} 次</span>
                </div>
            ) : null}
        </div>
    );
}

function UsageDistributions({summary}: { summary: AiUsageSummary }) {
    const totalTokens = summary.totals.totalTokens;
    const prefix = summary.totals.estimatedCount ? '~' : '';
    return (
        <div className="settings-usage-distributions">
            <SettingsGroup title="按业务场景分布">
                {summary.byScene.length ? (
                    <ul className="settings-usage-distribution-list">
                        {summary.byScene.map((row) => {
                            const share = totalTokens ? row.totalTokens / totalTokens * 100 : 0;
                            return (
                                <li key={row.scene}>
                                    <div>
                                        <strong>{sceneLabels[row.scene]}</strong><span>{prefix}{formatTokenCount(row.totalTokens)} Token</span>
                                    </div>
                                    <div className="settings-usage-share" role="meter"
                                         aria-label={`${sceneLabels[row.scene]} Token 占比`}
                                         aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}>
                                        <i style={{width: `${share}%`}}/>
                                    </div>
                                    <small>{numbers.format(row.requestCount)} 次
                                        · {percent(row.totalTokens, totalTokens)}</small>
                                </li>
                            );
                        })}
                    </ul>
                ) : <p className="settings-usage-empty">暂无场景数据</p>}
            </SettingsGroup>
            <SettingsGroup title="按模型分布">
                {summary.byModel.length ? (
                    <ul className="settings-usage-distribution-list">
                        {summary.byModel.map((row) => (
                            <li key={JSON.stringify([row.providerName, row.model])}>
                                <div><strong
                                    title={row.model}>{row.model}</strong><span>{prefix}{formatTokenCount(row.totalTokens)} Token</span>
                                </div>
                                <small
                                    title={row.providerName}>{row.providerName} · {numbers.format(row.requestCount)} 次
                                    · {latency(row.avgLatencyMs)}</small>
                                {row.errorCount ? <SettingsBadge
                                    tone="warning">{numbers.format(row.errorCount)} 次失败</SettingsBadge> : null}
                            </li>
                        ))}
                    </ul>
                ) : <p className="settings-usage-empty">暂无模型数据</p>}
            </SettingsGroup>
        </div>
    );
}

type LogPage = Awaited<ReturnType<UsageApi['list']>>;

function UsageTraces({api, query, revision, liveRevision, active, status, onStatus, search, onSearch}: {
    api: UsageApi;
    query: AiUsageLogQuery;
    revision: number;
    liveRevision: number;
    active: boolean;
    status: AiUsageStatus | '';
    onStatus(status: AiUsageStatus | ''): void;
    search: string;
    onSearch(search: string): void;
}) {
    const load = useCallback(() => api.list({...query, limit: PAGE_SIZE, offset: 0}), [api, query]);
    const [pin, setPin] = useState<{ load: typeof load; revision: number; liveRevision: number }>();
    const pinned = pin && pin.load === load && pin.revision === revision ? pin : undefined;
    const [traceRefresh, setTraceRefresh] = useState(0);
    const readRevision = revision + (pinned?.liveRevision ?? liveRevision) + traceRefresh;
    const {value: first, pending, failed} = useUsageRead(load, readRevision, active);
    const [more, setMore] = useState<{ first: LogPage; items: AiUsageLog[]; last: LogPage }>();
    const [loadingMore, setLoadingMore] = useState(false);
    const [failedMore, setFailedMore] = useState(false);
    const nextRequest = useRef<AbortController | null>(null);
    const loadedMore = more?.first === first ? more : undefined;
    const last = loadedMore?.last ?? first;
    const rows = first ? [...first.items, ...(loadedMore?.items ?? [])] : [];

    useEffect(() => {
        setLoadingMore(false);
        setFailedMore(false);
        setMore(undefined);
        return () => {
            nextRequest.current?.abort();
            nextRequest.current = null;
        };
    }, [first, load, active, readRevision]);

    async function loadMore() {
        if (!active || pending || nextRequest.current || !first || !last?.hasMore) return;
        const controller = new AbortController();
        nextRequest.current = controller;
        setLoadingMore(true);
        setFailedMore(false);
        setPin({load, revision, liveRevision: pinned?.liveRevision ?? liveRevision});
        try {
            const next = await api.list({
                ...query, limit: PAGE_SIZE, offset: last.offset + last.items.length, maxId: first.snapshotMaxId,
            });
            if (controller.signal.aborted) return;
            const previous = loadedMore?.items ?? [];
            const ids = new Set([...first.items, ...previous].map((row) => row.id));
            setMore({first, items: [...previous, ...next.items.filter((row) => !ids.has(row.id))], last: next});
        } catch {
            if (!controller.signal.aborted) setFailedMore(true);
        } finally {
            if (nextRequest.current === controller) {
                nextRequest.current = null;
                setLoadingMore(false);
            }
        }
    }

    function refreshTraces() {
        setPin(undefined);
        setTraceRefresh((value) => value + 1);
    }

    return (
        <SettingsGroup title="最近调用明细" description="时间以 UTC 显示，~ 表示估算值。">
            <div className="settings-usage-trace-filters">
                <input type="search" aria-label="搜索厂商或模型" placeholder="搜索厂商或模型" value={search}
                       maxLength={100}
                       onChange={(event) => onSearch(event.target.value)}/>
                <select aria-label="调用状态" value={status}
                        onChange={(event) => onStatus(event.target.value as AiUsageStatus | '')}>
                    <option value="">全部状态</option>
                    {Object.entries(statusLabels).map(([value, label]) => <option key={value}
                                                                                  value={value}>{label}</option>)}
                </select>
            </div>
            {pinned && pinned.liveRevision !== liveRevision ? (
                <div className="settings-usage-trace-update">
                    <span role="status">调用记录有更新</span>
                    <button type="button" onClick={refreshTraces}>刷新明细</button>
                </div>
            ) : null}
            {failed ? <p className="settings-usage-empty" role="alert">无法加载调用明细，请刷新后重试。</p> : null}
            {rows.length ? (
                <>
                    <div className="settings-usage-table-scroll" role="region" aria-label="调用明细表格" tabIndex={0}>
                        <table aria-label="调用明细">
                            <thead>
                            <tr>{['时间', '场景', '厂商 / 模型', '输入', '输出', '思考', '总 Token', '耗时', '状态'].map((label) => (
                                <th key={label} scope="col">{label}</th>
                            ))}</tr>
                            </thead>
                            <tbody>{rows.map((row) => <TraceRow key={row.id} row={row}/>)}</tbody>
                        </table>
                    </div>
                    <div className="settings-usage-trace-footer">
                        <span>已显示 {numbers.format(rows.length)} / {numbers.format(last!.total)} 条</span>
                        {last?.hasMore ? (
                            <button type="button" disabled={loadingMore || pending} onClick={() => void loadMore()}>
                                {loadingMore ? '正在加载…' : '加载更多'}
                            </button>
                        ) : null}
                    </div>
                    {failedMore ?
                        <p className="settings-usage-empty" role="alert">无法加载更多调用记录，请重试。</p> : null}
                </>
            ) : !failed ? (
                <p className="settings-usage-empty" role={pending ? 'status' : undefined}>
                    {pending ? '正在加载调用明细…' : '当前筛选下暂无调用明细'}
                </p>
            ) : null}
        </SettingsGroup>
    );
}

function TraceRow({row}: { row: AiUsageLog }) {
    const token = (value: number) => `${row.estimated ? '~' : ''}${numbers.format(value)}`;
    const errorLabel = row.errorSummary ? errorLabels.get(row.errorSummary) : undefined;
    return (
        <tr>
            <td>
                <time dateTime={row.createdAt}>{row.dayBucket}<small>{row.createdAt.slice(11, 19)}</small></time>
            </td>
            <td><SettingsBadge>{sceneLabels[row.scene]}</SettingsBadge></td>
            <td className="settings-usage-trace-model" title={`${row.providerName} / ${row.model}`}>
                <strong>{row.model}</strong><small>{row.providerName}</small>
            </td>
            <td>{token(row.promptTokens)}</td>
            <td>{token(row.completionTokens)}</td>
            <td>{token(row.reasoningTokens)}</td>
            <td><strong>{token(row.totalTokens)}</strong></td>
            <td>{latency(row.latencyMs)}</td>
            <td>
                <span className="settings-usage-status" data-status={row.status}>{statusLabels[row.status]}</span>
                {row.status === 'error' && errorLabel ? <small>{errorLabel}</small> : null}
            </td>
        </tr>
    );
}

async function readExportRows(api: UsageApi, query: AiUsageLogQuery, signal: AbortSignal) {
    const entries: AiUsageLog[] = [];
    let offset = 0;
    let snapshotMaxId: number | undefined;
    let total: number | undefined;
    for (; ;) {
        signal.throwIfAborted();
        const page = await api.list({
            ...query, limit: EXPORT_PAGE_SIZE, offset, ...(snapshotMaxId === undefined ? {} : {maxId: snapshotMaxId}),
        });
        signal.throwIfAborted();
        // Anchor every page to the first read so background requests do not shift offsets.
        snapshotMaxId ??= page.snapshotMaxId;
        total ??= page.total;
        if (page.total !== total) throw new Error('导出期间调用记录有变化。');
        entries.push(...page.items);
        if (!page.hasMore || !page.items.length) break;
        offset += page.items.length;
    }
    if (entries.length !== total) throw new Error('导出未读取所有调用记录。');
    return entries;
}

const exportColumns = [
    'id', 'createdAt', 'dayBucket', 'scene', 'providerId', 'providerName', 'model', 'promptTokens',
    'completionTokens', 'reasoningTokens', 'cachedTokens', 'totalTokens', 'estimated', 'latencyMs', 'status', 'errorSummary',
] as const satisfies readonly (keyof AiUsageLog)[];

function serializeExport(format: ExportFormat, rows: AiUsageLog[]) {
    const valueFor = (row: AiUsageLog, column: (typeof exportColumns)[number]) => {
        if (column !== 'errorSummary') return row[column];
        return row.errorSummary && errorLabels.has(row.errorSummary) ? row.errorSummary : undefined;
    };
    if (format === 'json') {
        return JSON.stringify(rows.map((row) => Object.fromEntries(exportColumns.map((column) => [column, valueFor(row, column)]))), null, 2);
    }
    const csvValue = (value: unknown) => {
        const string = String(value ?? '');
        // A provider can be given an arbitrary display name. Quote cells and prevent formula evaluation.
        const safe = /^\s*[=+\-@\t\r\n]/u.test(string) ? `'${string}` : string;
        return `"${safe.replaceAll('"', '""')}"`;
    };
    return '\uFEFF' + [exportColumns.join(','), ...rows.map((row) => exportColumns.map((column) => csvValue(valueFor(row, column))).join(','))].join('\r\n');
}

async function exportRows(format: ExportFormat, rows: AiUsageLog[], signal: AbortSignal): Promise<boolean> {
    const filename = `smartreader-ai-usage-${new Date().toISOString().slice(0, 10)}.${format}`;
    if (!isTauriRuntimeAvailable()) {
        const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
        const url = URL.createObjectURL(new Blob([serializeExport(format, rows)], {type}));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.append(link);
        try {
            link.click();
        } finally {
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 0);
        }
        return true;
    }

    const path = await save({defaultPath: filename, filters: [{name: format.toUpperCase(), extensions: [format]}]});
    if (!path) return false;
    signal.throwIfAborted();
    const bytes = new TextEncoder().encode(serializeExport(format, rows));
    // Reuse the native save pipeline granted by the file picker, including its cleanup on cancellation.
    const id = await invoke<number>('begin_notes_export', {path});
    try {
        for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) {
            signal.throwIfAborted();
            await invoke('write_notes_export', bytes.slice(offset, offset + 1024 * 1024), {headers: {'x-smartreader-export': String(id)}});
        }
        signal.throwIfAborted();
        await invoke('flush_notes_export', {id});
        signal.throwIfAborted();
        await invoke('finish_notes_export', {id});
        signal.throwIfAborted();
        await invoke('release_notes_export', {id});
        return true;
    } catch (error) {
        await invoke('abort_notes_export', {id});
        throw error;
    }
}
