import {webcrypto} from 'node:crypto';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {type AiGraphContext, emptyMetadata, type LibrarySnapshot} from '../library/libraryModels';
import {LibraryService} from '../library/libraryService';
import {createKnowledgeTestDependencies} from '../test/knowledgeTestSupport';
import {AiAssistant} from './AiAssistant';
import {type AiAnswer, AiService} from './aiService';
import type {HypergraphEdgeHit, HypergraphEntityHit, HypergraphStats, HypergraphStorage} from './knowledgeHypergraph';

async function setup(graphStorage?: HypergraphStorage) {
    let data: LibrarySnapshot | null = null;
    let revision = 0;
    const library = new LibraryService({
        load: async () => ({revision, data: structuredClone(data)}),
        commit: async (_expected, next) => {
            data = structuredClone(next);
            return ++revision;
        },
        readFile: async () => new Uint8Array(),
    }, async () => ({metadata: emptyMetadata(), pages: [{page: 2, text: '注意力改善记忆与学习。'}], pageCount: 3}));
    const ai = new AiService(library, vi.fn(), {
        ...createKnowledgeTestDependencies(),
        hypergraph: {storage: graphStorage}
    });
    await ai.saveProvider({
        name: '测试研究服务',
        baseUrl: 'https://api.example.test/v1',
        model: 'chat-model',
        models: ['second-model']
    }, 'fixture-key');
    const first = await library.importPdf(new TextEncoder().encode('%PDF-1.7\nfirst graph source'), '甲论文.pdf');
    const second = await library.importPdf(new TextEncoder().encode('%PDF-1.7\nsecond graph source'), '乙论文.pdf');
    const onOpenPaper = vi.fn();
    const mount = () => render(<AiAssistant library={library} ai={ai} onOpenPaper={onOpenPaper}/>);
    return {ai, first, second, onOpenPaper, mount};
}

const entity: HypergraphEntityHit = {
    id: 'entity',
    name: '记忆测试',
    normalizedName: '记忆测试',
    description: '用于测量记忆表现。',
    entityType: 'method',
    paperCount: 2,
    score: 1,
};
const emptyStats: HypergraphStats = {
    indexedPaperCount: 0,
    entityCount: 0,
    hyperedgeCount: 0,
    hyperCount: 0,
    binaryCount: 0,
    papers: []
};

function indexedStats(paperId: string): HypergraphStats {
    return {
        indexedPaperCount: 1, entityCount: 1, hyperedgeCount: 10, hyperCount: 10, binaryCount: 0,
        papers: [{
            paperId,
            modelKey: 'model',
            contentKey: 'content',
            updatedAt: '',
            status: 'ready',
            entityCount: 1,
            hyperedgeCount: 10
        }]
    };
}

function claim(paperId: string, id: string, summary: string, page: number): HypergraphEdgeHit {
    return {
        id, summary, paperId, page, chunkId: `${paperId}:0`, edgeKind: 'hyper', weight: 1, score: 1,
        memberEntities: [{id: entity.id, name: entity.name, entityType: entity.entityType, role: '测量方法'}]
    };
}

async function openPanel() {
    fireEvent.click(screen.getByText('知识库与检索范围').closest('summary')!);
    fireEvent.click(screen.getByRole('button', {name: '超图索引'}));
    return within(await screen.findByRole('region', {name: '文献超图'}));
}

beforeEach(() => vi.stubGlobal('crypto', webcrypto));

describe('AI knowledge hypergraph controls', () => {
    it('uses local hypergraph mode without Milvus credentials and restores it from the conversation', async () => {
        const {ai, mount} = await setup();
        await ai.saveKnowledgeSettings('milvus', 'https://milvus.example.test');
        const build = vi.spyOn(ai, 'buildHypergraph');
        const estimate = vi.spyOn(ai, 'estimateHypergraph');
        const ask = vi.spyOn(ai, 'ask').mockResolvedValueOnce({
            text: '本地回答',
            sources: [],
            providerName: '测试研究服务',
            retrieval: 'bm25'
        });
        const mounted = mount();
        fireEvent.change(screen.getByLabelText('科研问题'), {target: {value: '记忆如何测量？'}});
        expect(screen.getByRole('button', {name: '检索并提问'})).toBeDisabled();
        const mode = within(screen.getByRole('group', {name: '文献检索模式'}));
        expect(mode.getByRole('button', {name: '标准检索', pressed: true})).toBeInTheDocument();
        fireEvent.click(mode.getByRole('button', {name: '超图推理'}));
        const submit = screen.getByRole('button', {name: '检索并提问'});
        expect(submit).toBeEnabled();
        fireEvent.click(submit);
        await screen.findByText('本地回答');
        expect(ask).toHaveBeenCalledWith('记忆如何测量？', expect.objectContaining({
            grounding: 'library',
            ragMode: 'hypergraph'
        }));
        expect(build).not.toHaveBeenCalled();
        expect(estimate).not.toHaveBeenCalled();
        await waitFor(() => expect(ai.getAssistantSession()?.ragMode).toBe('hypergraph'));

        mounted.unmount();
        mount();
        expect(screen.getByRole('button', {name: '超图推理', pressed: true})).toBeInTheDocument();
        fireEvent.click(screen.getByRole('radio', {name: '直接与模型对话'}));
        expect(screen.queryByRole('group', {name: '文献检索模式'})).not.toBeInTheDocument();
        ai.dispose();
    });

    it('requires a fresh estimate before starting a build and exposes cancellation', async () => {
        const {ai, first, second, mount} = await setup();
        const ids = [first.id, second.id].sort();
        const stats = vi.spyOn(ai, 'getHypergraphStats').mockResolvedValue(emptyStats);
        const estimate = vi.spyOn(ai, 'estimateHypergraph').mockResolvedValue({
            paperCount: 1,
            skippedPaperCount: 1,
            extractionCalls: 3,
            embeddingCalls: 12,
            estimatedTokens: 6400,
            planKey: 'build-plan-hash',
        });
        let finish!: () => void;
        const work = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const build = vi.spyOn(ai, 'buildHypergraph').mockReturnValue(work);
        mount();
        const panel = await openPanel();
        expect(estimate).not.toHaveBeenCalled();
        fireEvent.click(panel.getByRole('button', {name: '预估构建 / 更新'}));
        await panel.findByText('约 6,400');
        expect(estimate).toHaveBeenCalledWith(ids, 'light', false);
        expect(build).not.toHaveBeenCalled();

        fireEvent.change(panel.getByLabelText('构建粒度'), {target: {value: 'full'}});
        expect(panel.queryByRole('button', {name: '开始构建'})).not.toBeInTheDocument();
        fireEvent.click(panel.getByRole('button', {name: '预估构建 / 更新'}));
        await panel.findByText('约 6,400');
        fireEvent.change(screen.getByLabelText('聊天模型'), {target: {value: 'second-model'}});
        await waitFor(() => expect(panel.queryByRole('button', {name: '开始构建'})).not.toBeInTheDocument());
        fireEvent.click(panel.getByRole('button', {name: '预估构建 / 更新'}));
        await panel.findByText('约 6,400');
        const cancel = vi.spyOn(ai, 'cancelHypergraph').mockImplementation(() => finish());
        fireEvent.click(panel.getByRole('button', {name: '开始构建'}));
        expect(build).toHaveBeenCalledExactlyOnceWith(ids, 'full', false, 'build-plan-hash');
        expect(panel.getByRole('progressbar', {name: '超图构建进度'})).toBeInTheDocument();
        fireEvent.click(panel.getByRole('button', {name: '取消构建'}));
        await panel.findByText('超图构建已取消，已完成的文献会在下次构建时复用。');
        expect(cancel).toHaveBeenCalledOnce();
        expect(stats).toHaveBeenCalledTimes(2);
        ai.dispose();
    });

    it('requires a separate rebuild estimate and confirms deletion in the active scope', async () => {
        let finishDelete!: () => void;
        const pendingDelete = new Promise<void>((resolve) => {
            finishDelete = resolve;
        });
        const {ai, first, second, mount} = await setup({
            save: vi.fn(), stats: vi.fn(), search: vi.fn(), overview: vi.fn(),
            delete: vi.fn(() => pendingDelete)
        });
        const ids = [first.id, second.id].sort();
        const stats = vi.spyOn(ai, 'getHypergraphStats').mockResolvedValue(indexedStats(first.id));
        vi.spyOn(ai, 'listHypergraphOverview').mockResolvedValue({entities: [], hyperedges: [], total: 0});
        const estimate = vi.spyOn(ai, 'estimateHypergraph').mockResolvedValue({
            paperCount: 2,
            skippedPaperCount: 0,
            extractionCalls: 2,
            embeddingCalls: 0,
            estimatedTokens: 4400,
            planKey: 'rebuild-plan-hash',
        });
        const build = vi.spyOn(ai, 'buildHypergraph').mockResolvedValue();
        const remove = vi.spyOn(ai, 'deleteHypergraph');
        mount();
        const panel = await openPanel();
        await waitFor(() => expect(panel.getByRole('button', {name: '预估重建'})).toBeEnabled());
        fireEvent.click(panel.getByRole('button', {name: '预估重建'}));
        const start = await panel.findByRole('button', {name: '开始重建'});
        expect(estimate).toHaveBeenCalledExactlyOnceWith(ids, 'light', true);
        expect(build).not.toHaveBeenCalled();
        fireEvent.click(start);
        await panel.findByText('当前范围的超图索引已更新。');
        expect(build).toHaveBeenCalledExactlyOnceWith(ids, 'light', true, 'rebuild-plan-hash');

        fireEvent.click(panel.getByRole('button', {name: '删除超图索引'}));
        expect(remove).not.toHaveBeenCalled();
        fireEvent.click(panel.getByRole('button', {name: '确认删除'}));
        await panel.findByText('正在删除超图索引…');
        expect(remove).toHaveBeenCalledExactlyOnceWith(ids);
        fireEvent.click(screen.getByRole('button', {name: '关闭知识库'}));
        expect(screen.queryByRole('region', {name: '文献超图'})).not.toBeInTheDocument();
        const reopened = await openPanel();
        expect(reopened.getByText('正在删除超图索引…')).toBeInTheDocument();
        expect(reopened.getByRole('button', {name: '预估构建 / 更新'})).toBeDisabled();
        stats.mockResolvedValue(emptyStats);
        await act(async () => finishDelete());
        await reopened.findByText('0 / 2 篇');
        expect(reopened.getByRole('button', {name: '预估构建 / 更新'})).toBeEnabled();
        ai.dispose();
    });

    it('filters entities, paginates their cross-paper claims and jumps to the matching PDF page', async () => {
        const {ai, first, second, mount, onOpenPaper} = await setup();
        vi.spyOn(ai, 'getHypergraphStats').mockResolvedValue(indexedStats(first.id));
        const overview = vi.spyOn(ai, 'listHypergraphOverview').mockImplementation(async ({
                                                                                              entityId,
                                                                                              offset
                                                                                          }) => entityId
            ? {
                entities: [entity],
                hyperedges: offset ? [claim(second.id, 'claim-b', '乙论文的复核论断', 3)] : [claim(first.id, 'claim-a', '甲论文的原始论断', 2)],
                total: 10
            }
            : {entities: [entity], hyperedges: [], total: 1});
        mount();
        const panel = await openPanel();
        await panel.findByRole('button', {name: /记忆测试/});
        fireEvent.change(panel.getByRole('combobox', {name: '超图实体类型'}), {target: {value: 'method'}});
        fireEvent.change(panel.getByRole('searchbox', {name: '搜索超图实体'}), {target: {value: '记忆'}});
        await waitFor(() => expect(overview).toHaveBeenLastCalledWith(expect.objectContaining({
            entityType: 'method',
            query: '记忆'
        })));
        fireEvent.click(await panel.findByRole('button', {name: /记忆测试/}));
        await panel.findByRole('button', {name: /甲论文的原始论断/});
        fireEvent.click(panel.getByRole('button', {name: '下一页'}));
        fireEvent.click(await panel.findByRole('button', {name: /乙论文的复核论断.*第 3 页/}));
        expect(overview).toHaveBeenLastCalledWith(expect.objectContaining({entityId: entity.id, offset: 8}));
        expect(onOpenPaper).toHaveBeenCalledExactlyOnceWith(second.id, 3);
        ai.dispose();
    });

    it('preserves graph evidence in the answer and links its claim to the original page', async () => {
        const {ai, first, mount, onOpenPaper} = await setup();
        const graphContext: AiGraphContext = {
            entities: [entity],
            hyperedges: [{...claim(first.id, 'answer-edge', '测试记忆表现是研究过程的一部分。', 2), sourceLabel: 'S1'}],
        };
        vi.spyOn(ai, 'ask').mockResolvedValueOnce({
            text: '基于图谱的回答。[S1]', providerName: '测试研究服务', retrieval: 'local-hypergraph',
            sources: [{label: 'S1', paperId: first.id, title: '甲论文', page: 2, excerpt: '原文摘录'}], graphContext
        });
        mount();
        fireEvent.click(screen.getByRole('button', {name: '超图推理'}));
        fireEvent.change(screen.getByLabelText('科研问题'), {target: {value: '如何测试记忆？'}});
        fireEvent.click(screen.getByRole('button', {name: '检索并提问'}));
        expect(await screen.findByText(/本地超图检索（命中 1 个实体 · 1 条论断）/)).toBeInTheDocument();
        fireEvent.click(screen.getByText('知识图谱推理脉络'));
        expect(within(screen.getByRole('list', {name: '命中实体'})).getByText('记忆测试')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: /测试记忆表现是研究过程的一部分。.*\[S1\].*第 2 页/}));
        expect(onOpenPaper).toHaveBeenCalledExactlyOnceWith(first.id, 2);
        await waitFor(() => expect(ai.getAssistantSession()?.messages.at(-1)?.graphContext).toEqual(graphContext));
        ai.dispose();
    });

    it('discards streamed answer, reasoning and usage when a source changes', async () => {
        const {ai, mount} = await setup();
        let fail!: () => void;
        const work = new Promise<AiAnswer>((_resolve, reject) => {
            fail = () => reject(Object.assign(new Error('文献来源已变化，请重新提问。'), {code: 'KNOWLEDGE_SOURCE_CHANGED'}));
        });
        vi.spyOn(ai, 'ask').mockImplementationOnce(async (_question, options) => {
            options?.onReasoning?.('旧来源推理片段');
            options?.onDelta?.('旧来源回答片段');
            options?.onUsage?.({promptTokens: 11, completionTokens: 2, totalTokens: 13});
            return work;
        });
        mount();
        fireEvent.click(screen.getByRole('button', {name: '超图推理'}));
        fireEvent.change(screen.getByLabelText('科研问题'), {target: {value: '如何测试记忆？'}});
        fireEvent.click(screen.getByRole('button', {name: '检索并提问'}));
        const answer = within(await screen.findByRole('article', {name: '助手消息'}));
        expect(await answer.findByText('旧来源回答片段')).toBeInTheDocument();
        expect(answer.getByText('旧来源推理片段')).toBeInTheDocument();
        expect(answer.getByRole('group', {name: /输入 11 Token/})).toBeInTheDocument();

        await act(async () => fail());
        expect(await answer.findByRole('alert')).toHaveTextContent('文献来源已变化，请重新提问。');
        expect(answer.queryByText(/旧来源/)).not.toBeInTheDocument();
        expect(answer.queryByRole('group', {name: /Token/})).not.toBeInTheDocument();
        await waitFor(() => {
            const saved = ai.getAssistantSession()?.messages.at(-1);
            expect(saved).toMatchObject({content: '', error: '文献来源已变化，请重新提问。'});
            for (const field of ['reasoning', 'thinkingDurationMs', 'usage', 'sources', 'graphContext']) expect(saved).not.toHaveProperty(field);
        });
        ai.dispose();
    });
});
