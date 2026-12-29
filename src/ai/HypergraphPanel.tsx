import {BookOpen, ChevronRight, Network} from 'lucide-react';
import {useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {errorMessage} from '../library/libraryService';
import type {AiGraphContext, KnowledgeEntityType} from '../library/libraryModels';
import type {AiService, HypergraphEstimate, HypergraphProgress} from './aiService';
import type {HypergraphBuildMode} from './hypergraphExtractor';

const entityLabels: Record<KnowledgeEntityType, string> = {
    method: '方法', dataset: '数据集', metric: '指标', task: '任务', concept: '概念', author: '作者', other: '其他',
};
const phaseLabels: Record<HypergraphProgress['phase'], string> = {
    indexing: '整理文献片段',
    extracting: '抽取实体与论断',
    saving: '保存超图索引',
    done: '已处理',
    error: '部分文献处理失败',
};
const modeLabels: Record<HypergraphBuildMode, string> = {light: '轻量', full: '完整'};
const pageSize = 8;
const number = new Intl.NumberFormat('zh-CN');

type Stats = Awaited<ReturnType<AiService['getHypergraphStats']>>;
type Overview = Awaited<ReturnType<AiService['listHypergraphOverview']>>;
type Claim = Omit<AiGraphContext['hyperedges'][number], 'sourceLabel'> & { sourceLabel?: string };
type EvidenceProps = {
    paperTitle(id: string): string | undefined;
    onOpenClaim(paperId: string, page: number): void;
};
type BuildPlan = { key: string; force: boolean; mode: HypergraphBuildMode; estimate: HypergraphEstimate };

export function HypergraphPanel({
                                    ai,
                                    paperIds,
                                    canBuild,
                                    disabled,
                                    configurationKey,
                                    paperTitle,
                                    onOpenClaim
                                }: EvidenceProps & {
    ai: AiService;
    paperIds: string[];
    canBuild: boolean;
    disabled: boolean;
    configurationKey: string;
}) {
    const id = useId();
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const scopeKey = JSON.stringify([...new Set(paperIds)].sort());
    const scope = useMemo(() => JSON.parse(scopeKey) as string[], [scopeKey]);
    const [revision, refresh] = useState(0);
    const [stats, setStats] = useState<Stats>();
    const [statsError, setStatsError] = useState<string>();
    const [mode, setMode] = useState<HypergraphBuildMode>('light');
    const [plan, setPlan] = useState<BuildPlan>();
    const [action, setAction] = useState<'estimate' | 'build' | 'delete'>();
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [cancelRequested, setCancelRequested] = useState(false);
    const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
    const running = useRef(false);
    const mounted = useRef(true);
    const canceling = useRef(false);
    const building = Boolean(activity.hypergraphBuilding) || action === 'build';
    const deleting = Boolean(activity.hypergraphDeleting) || action === 'delete';
    const serviceBusy = Boolean(activity.hypergraphBuilding || activity.hypergraphDeleting);
    const refreshOnExternalCompletion = useRef(false);
    const planKey = JSON.stringify([scopeKey, configurationKey, mode]);
    const latestPlanKey = useRef(planKey);
    latestPlanKey.current = planKey;
    const currentPlan = plan?.key === planKey ? plan : undefined;
    const controlsDisabled = disabled || building || deleting || Boolean(action);
    const progress = activity.hypergraphProgress;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    useEffect(() => {
        setPlan(undefined);
        setConfirmDelete(false);
    }, [planKey]);

    useEffect(() => {
        let current = true;
        if (!scope.length) {
            setStats(undefined);
            setStatsError(undefined);
        } else {
            setStatsError(undefined);
            void ai.getHypergraphStats(scope).then((next) => {
                if (current) setStats(next);
            }).catch((failure: unknown) => {
                if (current) setStatsError(errorMessage(failure));
            });
        }
        return () => {
            current = false;
        };
    }, [ai, scope, revision]);

    useEffect(() => {
        if (serviceBusy) {
            // Tasks survive closing this panel. A newly opened panel can observe
            // completion without owning the original promise.
            refreshOnExternalCompletion.current = !running.current;
        } else if (refreshOnExternalCompletion.current) {
            refreshOnExternalCompletion.current = false;
            refresh((current) => current + 1);
        }
    }, [serviceBusy]);

    useEffect(() => {
        if (deleting) {
            setPlan(undefined);
            setConfirmDelete(false);
        }
    }, [deleting]);

    useEffect(() => {
        if (building || !cancelRequested) return;
        setCancelRequested(false);
        setFeedback({message: '超图构建已取消，已完成的文献会在下次构建时复用。'});
    }, [building, cancelRequested]);

    async function run(next: NonNullable<typeof action>, task: () => Promise<void>) {
        if (running.current || controlsDisabled) return;
        running.current = true;
        canceling.current = false;
        setAction(next);
        setFeedback(undefined);
        try {
            await task();
        } catch (failure) {
            if (mounted.current && !canceling.current) setFeedback({message: errorMessage(failure), error: true});
        } finally {
            running.current = false;
            if (mounted.current) {
                setAction(undefined);
                if (next !== 'estimate') refresh((current) => current + 1);
            }
        }
    }

    function estimate(force: boolean) {
        if (!canBuild || !scope.length) return;
        void run('estimate', async () => {
            setPlan(undefined);
            setConfirmDelete(false);
            const result = await ai.estimateHypergraph(scope, mode, force);
            if (mounted.current && latestPlanKey.current === planKey) setPlan({
                key: planKey,
                mode,
                force,
                estimate: result
            });
        });
    }

    function build() {
        if (!canBuild || !currentPlan?.estimate.planKey || currentPlan.estimate.paperCount === 0) return;
        const {force, mode: buildMode, estimate: {planKey: expectedPlanKey}} = currentPlan;
        void run('build', async () => {
            setPlan(undefined);
            await ai.buildHypergraph(scope, buildMode, force, expectedPlanKey);
            if (mounted.current && !canceling.current) setFeedback({message: '当前范围的超图索引已更新。'});
        });
    }

    function remove() {
        if (!scope.length || !confirmDelete) return;
        void run('delete', async () => {
            await ai.deleteHypergraph(scope);
            if (mounted.current) {
                setConfirmDelete(false);
                setPlan(undefined);
                setFeedback({message: '已删除当前范围的超图索引。'});
            }
        });
    }

    function cancel() {
        canceling.current = true;
        setCancelRequested(true);
        ai.cancelHypergraph();
    }

    const failures = stats?.papers.filter((paper) => paper.status === 'error').length ?? 0;
    const counts = currentPlan?.estimate;
    const hasIndex = Boolean(stats?.papers.length);
    return (
        <section className="ai-hypergraph-panel" aria-labelledby={`${id}-title`}>
            <div className="ai-hypergraph-heading">
                <h2 id={`${id}-title`}>文献超图</h2>
                <p className="ai-muted">从当前范围的未加密文献提取实体与论断。加密文献仅参与内存 Hybrid
                    检索，公开文献继续使用超图。</p>
            </div>
            <dl className="ai-graph-metrics" aria-label="超图状态">
                <div>
                    <dt>已建超图</dt>
                    <dd>{number.format(stats?.indexedPaperCount ?? 0)} / {number.format(scope.length)} 篇</dd>
                </div>
                <div>
                    <dt>实体</dt>
                    <dd>{number.format(stats?.entityCount ?? 0)}</dd>
                </div>
                <div
                    title={stats ? `多元超边 ${number.format(stats.hyperCount)} · 二元关系 ${number.format(stats.binaryCount)}` : undefined}>
                    <dt>超边</dt>
                    <dd>{number.format(stats?.hyperedgeCount ?? 0)}</dd>
                </div>
            </dl>
            {statsError ? <p className="settings-error" role="alert">无法读取超图状态：{statsError}</p> : null}
            {!stats && !statsError && scope.length > 0 ?
                <p className="ai-muted" role="status">正在读取超图状态…</p> : null}
            {failures ? <p className="ai-muted">{failures} 篇构建失败。更新索引时可以重试。</p> : null}
            {!scope.length ? <p className="ai-muted">当前范围没有可构建超图的未加密文献。</p> : null}
            {!canBuild && scope.length > 0 ?
                <p className="ai-muted">请先配置 AI 模型；若密钥已加密保存，请先解锁。</p> : null}
            <div className="ai-graph-actions">
                <label htmlFor={`${id}-mode`}>构建粒度</label>
                <select id={`${id}-mode`} value={mode} disabled={controlsDisabled || !canBuild || !scope.length}
                        onChange={(event) => setMode(event.target.value === 'full' ? 'full' : 'light')}>
                    <option value="light">轻量 · 按篇提取</option>
                    <option value="full">完整 · 逐段提取</option>
                </select>
                <button type="button" disabled={controlsDisabled || !canBuild || !scope.length}
                        onClick={() => estimate(false)}>预估构建 / 更新
                </button>
                <button type="button" disabled={controlsDisabled || !canBuild || !hasIndex}
                        onClick={() => estimate(true)}>预估重建
                </button>
                <button type="button" className="ai-graph-delete" disabled={controlsDisabled || !hasIndex}
                        onClick={() => {
                            setPlan(undefined);
                            setConfirmDelete(true);
                        }}>删除超图索引
                </button>
            </div>
            {deleting ? <p className="ai-muted" role="status">正在删除超图索引…</p> : null}
            {action === 'estimate' ? <p className="ai-muted" role="status">正在计算构建预估…</p> : null}
            {currentPlan && counts ? <div className="ai-graph-plan">
                <strong>{currentPlan.force ? '重建' : '构建 / 更新'}预估 · {modeLabels[currentPlan.mode]}</strong>
                <p>{counts.paperCount} 篇待处理 · {counts.skippedPaperCount} 篇将复用现有索引</p>
                <dl className="ai-graph-metrics">
                    <div>
                        <dt>抽取调用</dt>
                        <dd>{number.format(counts.extractionCalls)}</dd>
                    </div>
                    <div>
                        <dt>最多向量请求</dt>
                        <dd>{number.format(counts.embeddingCalls)}</dd>
                    </div>
                    <div>
                        <dt>预估抽取 Token</dt>
                        <dd>约 {number.format(counts.estimatedTokens)}</dd>
                    </div>
                </dl>
                <p className="ai-muted">{!counts.paperCount ? '当前范围的索引已是最新。需要重新提取时，可选择预估重建。'
                    : counts.planKey ? '开始后才会调用 AI 服务。实际用量取决于模型输出。' : '无法确认本次构建计划，请重新预估。'}</p>
                <div className="ai-graph-actions">
                    <button type="button" className="primary-action"
                            disabled={controlsDisabled || !canBuild || !counts.planKey || counts.paperCount === 0}
                            onClick={build}>{currentPlan.force ? '开始重建' : '开始构建'}</button>
                    <button type="button" onClick={() => setPlan(undefined)}>关闭预估</button>
                </div>
            </div> : null}
            {confirmDelete ? <div className="ai-graph-plan">
                <p>删除当前 {scope.length} 篇文献的超图索引？原文和标准检索索引会保留。</p>
                <div className="ai-graph-actions">
                    <button type="button" className="ai-graph-delete" disabled={controlsDisabled}
                            onClick={remove}>确认删除
                    </button>
                    <button type="button" disabled={controlsDisabled} onClick={() => setConfirmDelete(false)}>取消删除
                    </button>
                </div>
            </div> : null}
            {building && !deleting ? <div className="ai-graph-progress" aria-live="polite">
                <div>
                    <strong>{cancelRequested ? '正在取消构建…' : progress ? phaseLabels[progress.phase] : '准备构建超图…'}</strong>
                    {progress?.currentPaperId ?
                        <p className="ai-muted">{paperTitle(progress.currentPaperId)}</p> : null}
                    {progress && progress.total > 0 ? <>
                        <progress aria-label="超图构建进度" max={progress.total} value={progress.completed}/>
                        <span>{progress.completed} / {progress.total} 篇</span>
                    </> : <progress aria-label="超图构建进度"/>}
                </div>
                <button type="button" disabled={cancelRequested} onClick={cancel}>取消构建</button>
            </div> : null}
            {feedback ? <p className={feedback.error ? 'settings-error' : 'ai-muted'}
                           role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null}
            {!building && !deleting && !feedback && progress?.phase === 'error' && progress.error ?
                <p className="settings-error" role="alert">{progress.error}</p> : null}
            {Boolean(stats?.entityCount) ?
                <HypergraphBrowser ai={ai} scope={scope} revision={revision} building={building || deleting}
                                   paperTitle={paperTitle} onOpenClaim={onOpenClaim}/> : null}
        </section>
    );
}

function HypergraphBrowser({ai, scope, revision, building, paperTitle, onOpenClaim}: EvidenceProps & {
    ai: AiService;
    scope: string[];
    revision: number;
    building: boolean;
}) {
    const id = useId();
    const [query, setQuery] = useState('');
    const [entityType, setEntityType] = useState<KnowledgeEntityType | ''>('');
    const [entity, setEntity] = useState<Overview['entities'][number]>();
    const [offset, setOffset] = useState(0);
    const [result, setResult] = useState<{ key: string; value?: Overview; error?: string }>();
    const key = JSON.stringify([scope, revision, query.trim(), entityType, entity?.id, offset]);
    const state = result?.key === key ? result : undefined;
    const overview = state?.value;

    useEffect(() => {
        if (building) return;
        let current = true;
        // Filter the entity list while typing; navigating a selected entity needs
        // only the entity and its claim page.
        void ai.listHypergraphOverview({
            paperIds: scope, offset, limit: pageSize,
            ...(entity ? {entityId: entity.id} : {
                entityType: entityType || undefined,
                query: query.trim() || undefined
            }),
        }).then((value) => {
            if (current) setResult({key, value});
        }).catch((failure: unknown) => {
            if (current) setResult({key, error: errorMessage(failure)});
        });
        return () => {
            current = false;
        };
    }, [ai, scope, building, key, query, entityType, entity, offset]);

    useEffect(() => {
        if (overview && offset > 0 && offset >= overview.total) {
            setOffset(Math.floor(Math.max(0, overview.total - 1) / pageSize) * pageSize);
        }
    }, [offset, overview]);

    function selectEntity(next?: Overview['entities'][number]) {
        setEntity(next);
        setOffset(0);
    }

    return (
        <section className="ai-graph-browser" aria-labelledby={`${id}-browse`}>
            <h3 id={`${id}-browse`}>实体与跨文献论断</h3>
            {entity ? <div className="ai-graph-entity-focus">
                <button type="button" onClick={() => selectEntity()}>返回实体列表</button>
                <GraphEntity entity={entity}/>
                {entity.description ? <p className="ai-muted">{entity.description}</p> : null}
            </div> : <div className="ai-graph-filters">
                <input type="search" aria-label="搜索超图实体" placeholder="搜索实体名称" value={query}
                       onChange={(event) => {
                           setQuery(event.target.value);
                           setOffset(0);
                       }}
                       onKeyDown={(event) => {
                           if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
                       }}/>
                <select aria-label="超图实体类型" value={entityType}
                        onChange={(event) => {
                            setEntityType(event.target.value as KnowledgeEntityType | '');
                            setOffset(0);
                        }}>
                    <option value="">全部类型</option>
                    {Object.entries(entityLabels).map(([value, label]) => <option key={value}
                                                                                  value={value}>{label}</option>)}
                </select>
            </div>}
            {state?.error ? <p className="settings-error" role="alert">无法读取图谱：{state.error}</p> : null}
            {!state && !building ? <p className="ai-muted" role="status">正在读取图谱…</p> : null}
            {overview && (entity
                ? overview.hyperedges.length ?
                    <GraphClaims claims={overview.hyperedges} paperTitle={paperTitle} onOpenClaim={onOpenClaim}/>
                    : <p className="ai-muted">当前范围没有关联论断。</p>
                : overview.entities.length ? <ul className="ai-graph-entities" aria-label="图谱实体">
                    {overview.entities.map((item) => <li key={item.id}>
                        <button type="button" className="ai-graph-entity-button" onClick={() => selectEntity(item)}>
                            <GraphEntity entity={item}/>
                            <small>{number.format(item.paperCount)} 篇</small>
                        </button>
                    </li>)}
                </ul> : <p className="ai-muted">没有匹配的实体。</p>)}
            {overview && overview.total > pageSize ?
                <div className="ai-graph-pager" role="group" aria-label={entity ? '论断分页' : '实体分页'}>
                    <button type="button" disabled={!offset}
                            onClick={() => setOffset((current) => Math.max(0, current - pageSize))}>上一页
                    </button>
                    <span>{Math.floor(offset / pageSize) + 1} / {Math.ceil(overview.total / pageSize)} 页</span>
                    <button type="button" disabled={offset + pageSize >= overview.total}
                            onClick={() => setOffset((current) => current + pageSize)}>下一页
                    </button>
                </div> : null}
        </section>
    );
}

function GraphEntity({entity}: { entity: AiGraphContext['entities'][number] }) {
    return <span className="ai-graph-entity" title={entity.description || undefined}>
    <span>{entity.name}</span><small>{entityLabels[entity.entityType]}</small>
  </span>;
}

function GraphClaims({claims, paperTitle, onOpenClaim}: EvidenceProps & { claims: Claim[] }) {
    return <ul className="ai-graph-claims" aria-label="关联论断">
        {claims.map((claim) => <li key={claim.id}>
            <button type="button" className="ai-graph-claim" onClick={() => onOpenClaim(claim.paperId, claim.page)}>
                <strong>{claim.summary}</strong>
                {claim.memberEntities.length ? <small>{claim.memberEntities.map(({
                                                                                     name,
                                                                                     role
                                                                                 }) => role ? `${name}（${role}）` : name).join(' · ')}</small> : null}
                <span><BookOpen size={13}
                                aria-hidden="true"/>{claim.sourceLabel ? `[${claim.sourceLabel}] ` : ''}{paperTitle(claim.paperId) ?? '来源文献'} · 第 {claim.page} 页</span>
            </button>
        </li>)}
    </ul>;
}

export function HypergraphReasoning({context, paperTitle, onOpenClaim}: EvidenceProps & { context: AiGraphContext }) {
    if (!context.entities.length && !context.hyperedges.length) return null;
    return <details className="ai-sources-panel ai-graph-reasoning">
        <summary><ChevronRight size={13} aria-hidden="true" className="ai-disclosure-chevron"/><Network size={15} aria-hidden="true"/>知识图谱推理脉络</summary>
        {context.entities.length ? <ul className="ai-graph-entities" aria-label="命中实体">
            {context.entities.map((entity) => <li key={entity.id}><GraphEntity entity={entity}/></li>)}
        </ul> : null}
        {context.hyperedges.length ?
            <GraphClaims claims={context.hyperedges} paperTitle={paperTitle} onOpenClaim={onOpenClaim}/> : null}
    </details>;
}
