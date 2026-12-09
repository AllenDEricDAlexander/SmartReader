import {webcrypto} from 'node:crypto';
import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {AiService} from '../ai/aiService';
import {defaultAiPrompts, maxAiPromptLength} from '../ai/aiPrompts';
import type {requestEmbeddings} from '../ai/embeddingsClient';
import {ResearchContext} from '../app/ResearchContext';
import {CommandRegistry} from '../commands/commandRegistry';
import {LibraryService} from '../library/libraryService';
import type {LibrarySnapshot} from '../library/libraryModels';
import {AiSettings} from './AiSettings';
import {SettingsWorkspace} from './SettingsWorkspace';
import {defaultReaderPreferences} from '../preferences/preferencesStore';

async function setup(embeddings?: typeof requestEmbeddings) {
    let data: LibrarySnapshot | null = null;
    let revision = 0;
    const library = new LibraryService({
        load: async () => ({revision, data: structuredClone(data)}),
        commit: async (_expected, next) => {
            data = structuredClone(next);
            return ++revision;
        },
        readFile: async () => new Uint8Array(),
    });
    await library.initialize();
    const completion = vi.fn().mockResolvedValue('OK');
    const ai = new AiService(library, completion, {embeddings});
    return {library, ai, completion};
}

function fillProvider() {
    fireEvent.change(screen.getByLabelText('厂商名称'), {target: {value: '我的兼容厂商'}});
    fireEvent.change(screen.getByLabelText('Base URL'), {target: {value: 'https://api.example.com/v1'}});
    fireEvent.change(screen.getByLabelText('模型名称'), {target: {value: 'user-selected-model'}});
    fireEvent.change(screen.getByLabelText('API Key'), {target: {value: 'private-session-key'}});
}

beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
});

describe('AI settings', () => {
    it('edits, saves and restores prompts per mode through the desktop settings navigation', async () => {
        const {library, ai} = await setup();
        const mountSettings = () => render(<ResearchContext.Provider value={{library, ai}}>
            <SettingsWorkspace commandRegistry={new CommandRegistry()} preferences={defaultReaderPreferences}
                               openSessionCount={0}
                               recentDocumentCount={0} onClose={vi.fn()} onSave={vi.fn()}/>
        </ResearchContext.Provider>);
        const mount = mountSettings();
        fireEvent.click(screen.getByRole('button', {name: 'AI 提示词'}));
        expect(screen.getByRole('textbox', {name: '文献问答系统提示词'})).toHaveValue(defaultAiPrompts.library);
        const modes = within(screen.getByRole('tablist', {name: '使用场景'}));
        const readerTab = modes.getByRole('tab', {name: '阅读抽屉'});
        const directTab = modes.getByRole('tab', {name: '模型直答'});
        const prompt = '回答先给出结论。';
        fireEvent.keyDown(modes.getByRole('tab', {name: '文献问答', selected: true}), {key: 'ArrowLeft'});
        expect(readerTab).toHaveFocus();
        expect(readerTab).toHaveAttribute('aria-selected', 'true');
        fireEvent.change(screen.getByRole('textbox', {name: '阅读抽屉系统提示词'}), {target: {value: prompt}});
        expect(screen.getByText(`${prompt.length} / ${maxAiPromptLength}`)).toBeInTheDocument();
        expect(screen.getByText('已自定义')).toBeInTheDocument();
        fireEvent.click(directTab);
        expect(screen.getByRole('textbox', {name: '模型直答系统提示词'})).toHaveValue(defaultAiPrompts.direct);
        expect(screen.getByText('内置默认')).toBeInTheDocument();
        fireEvent.click(readerTab);
        expect(screen.getByRole('textbox', {name: '阅读抽屉系统提示词'})).toHaveValue(prompt);
        fireEvent.click(directTab);
        fireEvent.click(screen.getByRole('button', {name: '保存提示词'}));
        await screen.findByText('提示词已保存。');
        expect(readerTab).toHaveAccessibleDescription('已自定义');
        mount.unmount();

        mountSettings();
        fireEvent.click(screen.getByRole('button', {name: 'AI 提示词'}));
        const restoredTab = screen.getByRole('tab', {name: '阅读抽屉'});
        fireEvent.click(restoredTab);
        const editor = screen.getByRole('textbox', {name: '阅读抽屉系统提示词'});
        expect(editor).toHaveValue('回答先给出结论。');
        fireEvent.click(screen.getByRole('button', {name: '恢复此场景默认'}));
        expect(editor).toHaveValue(defaultAiPrompts.reader);
        fireEvent.click(screen.getByRole('button', {name: '保存提示词'}));
        await screen.findByText('提示词已保存。');
        expect(library.getView().snapshot.ai.prompts?.reader).toBeUndefined();
        expect(restoredTab).not.toHaveAccessibleDescription();
        ai.dispose();
    });

    it('opens the provider selected by the current conversation even when defaults point to another provider', async () => {
        const {library, ai} = await setup();
        const one = await ai.saveProvider({
            name: '厂商甲',
            baseUrl: 'https://one.example/v1',
            model: 'one'
        }, 'fixture-one');
        const first = ai.getView().activeConversationId!;
        const two = await ai.saveProvider({
            name: '厂商乙',
            baseUrl: 'https://two.example/v1',
            model: 'two'
        }, 'fixture-two');
        await ai.createConversation();
        await ai.selectProvider(two.id);
        await ai.selectConversation(first);
        expect(library.getView().snapshot.ai.activeProviderId).toBe(two.id);
        render(<AiSettings library={library} ai={ai}/>);
        const providers = within(screen.getByRole('group', {name: '选择厂商配置'}));
        expect(providers.getByRole('button', {
            name: /厂商甲.*当前使用.*one.*已就绪/,
            pressed: true
        })).toBeInTheDocument();
        expect(providers.getByRole('button', {name: /厂商乙/, pressed: false})).toBeInTheDocument();
        expect(screen.getByLabelText('厂商名称')).toHaveValue('厂商甲');
        expect(screen.queryByRole('button', {name: '设为当前厂商'})).not.toBeInTheDocument();
        ai.dispose();
    });

    it('preserves each conversation model when saving a new key for their shared provider', async () => {
        const {library, ai, completion} = await setup();
        const provider = await ai.saveProvider({
            name: '共用厂商',
            baseUrl: 'https://one.example/v1',
            model: 'one',
            models: ['two']
        }, 'fixture-old');
        const first = ai.getView().activeConversationId!;
        await ai.createConversation();
        const second = ai.getView().activeConversationId!;
        await ai.selectProvider(provider.id, 'two');
        await ai.selectConversation(first);
        render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByLabelText('模型名称')).toHaveValue('two');
        fireEvent.change(screen.getByLabelText('API Key'), {target: {value: 'fixture-new'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(ai.getView().conversationSelection?.model).toBe('one');
        expect(library.getView().snapshot.aiConversations?.entries.find((entry) => entry.id === second)?.selection?.model).toBe('two');
        await ai.ask('继续', {grounding: 'direct'});
        expect(completion.mock.calls.at(-1)!.slice(0, 2)).toEqual([expect.objectContaining({
            id: provider.id,
            model: 'one'
        }), 'fixture-new']);
        ai.dispose();
    });

    it('saves, reopens and edits multiple chat model presets while sharing the provider key', async () => {
        const {library, ai} = await setup();
        const first = render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByLabelText('其他可选模型'), {target: {value: ' fast-model \n\ndeep-model\nfast-model\nuser-selected-model'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        const provider = library.getView().snapshot.ai.providers[0];
        expect(provider.models).toEqual(['user-selected-model', 'fast-model', 'deep-model']);
        expect(ai.hasApiKey(provider.id)).toBe(true);
        first.unmount();
        render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByLabelText('其他可选模型')).toHaveValue('fast-model\ndeep-model');
        expect(screen.getByLabelText('API Key')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('其他可选模型'), {target: {value: 'deep-model'}});
        expect(screen.getByRole('button', {name: '验证连接'})).toBeDisabled();
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0].models).toEqual(['user-selected-model', 'deep-model']);
        expect(ai.hasApiKey(provider.id)).toBe(true);
        ai.dispose();
    });

    it('saves a local provider without a key, verifies both models and enables auto-enrichment', async () => {
        const embeddings = vi.fn<typeof requestEmbeddings>().mockResolvedValue([[0, 1, 0]]);
        const {library, ai, completion} = await setup(embeddings);
        render(<AiSettings library={library} ai={ai}/>);
        fireEvent.change(screen.getByLabelText('厂商名称'), {target: {value: '本地模型服务'}});
        fireEvent.change(screen.getByLabelText('Base URL'), {target: {value: 'http://localhost:11434/v1'}});
        fireEvent.change(screen.getByLabelText('模型名称'), {target: {value: 'local-model'}});
        fireEvent.change(screen.getByLabelText('其他可选模型'), {target: {value: 'fast-model'}});
        fireEvent.change(screen.getByLabelText('Embedding 模型'), {target: {value: 'local-embedding'}});
        expect(screen.getByLabelText('API Key')).toHaveAccessibleDescription('可选（本地或免鉴权服务可留空）');
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        const provider = library.getView().snapshot.ai.providers[0];
        expect(provider.models).toEqual(['local-model', 'fast-model']);
        expect(within(screen.getByRole('group', {name: '选择厂商配置'})).getByRole('button', {name: /本地模型服务.*无鉴权直连/})).toBeInTheDocument();
        expect(screen.getByText('未配置密钥（无鉴权直连，适用于本地模型服务）')).toBeInTheDocument();
        expect(ai.hasApiKey(provider.id)).toBe(false);
        fireEvent.click(screen.getByRole('button', {name: '验证连接'}));
        await screen.findByText('连接验证成功。');
        expect(completion).toHaveBeenCalledWith(expect.objectContaining({id: provider.id}), '', expect.any(Array), expect.any(Object));
        fireEvent.click(screen.getByRole('button', {name: '验证向量模型'}));
        await screen.findByText('向量模型验证成功，维度 3。');
        expect(embeddings).toHaveBeenCalledWith(expect.objectContaining({embeddingModel: 'local-embedding'}), '', ['知识库向量连接验证。'],
            expect.objectContaining({trackUsage: false, onUsage: expect.any(Function)}));
        fireEvent.click(screen.getByLabelText('导入后自动 AI 补全与分类'));
        await screen.findByText('自动补全设置已保存。');
        expect(library.getView().snapshot.ai.autoEnrich).toBe(true);
        ai.dispose();
    });

    it('saves generation parameters and restores them when the settings page reopens', async () => {
        const {library, ai} = await setup();
        const first = render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByRole('spinbutton', {name: '最大输出 Token'}), {target: {value: '8192'}});
        fireEvent.change(screen.getByRole('spinbutton', {name: '上下文窗口'}), {target: {value: '128000'}});
        fireEvent.change(screen.getByRole('spinbutton', {name: '温度'}), {target: {value: '0'}});
        fireEvent.change(screen.getByRole('combobox', {name: '思考模式'}), {target: {value: 'enabled'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0]).toMatchObject({
            maxTokens: 8192, contextWindow: 128000, temperature: 0, thinkingMode: 'enabled',
        });

        first.unmount();
        render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByRole('spinbutton', {name: '最大输出 Token'})).toHaveValue(8192);
        expect(screen.getByRole('spinbutton', {name: '上下文窗口'})).toHaveValue(128000);
        expect(screen.getByRole('spinbutton', {name: '温度'})).toHaveValue(0);
        expect(screen.getByRole('combobox', {name: '思考模式'})).toHaveValue('enabled');
        ai.dispose();
    });

    it('resets the draft on provider switch and clears optional overrides when saved with model defaults', async () => {
        const {library, ai} = await setup();
        const configured = await ai.saveProvider({
            name: '已配置厂商', baseUrl: 'https://one.example/v1', model: 'one',
            maxTokens: 4096, contextWindow: 32768, temperature: 0.7, thinkingMode: 'disabled'
        }, 'first-key');
        await ai.saveProvider({name: '默认参数厂商', baseUrl: 'https://two.example/v1', model: 'two'}, 'second-key');
        render(<AiSettings library={library} ai={ai}/>);
        const providers = within(screen.getByRole('group', {name: '选择厂商配置'}));
        const temperature = screen.getByRole('spinbutton', {name: '温度'});
        const thinking = screen.getByRole('combobox', {name: '思考模式'});
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        fireEvent.change(temperature, {target: {value: '1.2'}});
        expect(screen.getByRole('button', {name: '验证连接'})).toBeDisabled();

        fireEvent.click(providers.getByRole('button', {name: /默认参数厂商/}));
        expect(temperature).toHaveValue(null);
        expect(thinking).toHaveValue('auto');
        fireEvent.click(providers.getByRole('button', {name: /已配置厂商/}));
        expect(temperature).toHaveValue(0.7);
        expect(thinking).toHaveValue('disabled');
        for (const label of ['最大输出 Token', '上下文窗口', '温度']) {
            fireEvent.change(screen.getByRole('spinbutton', {name: label}), {target: {value: ''}});
        }
        fireEvent.change(thinking, {target: {value: 'auto'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        const updated = library.getView().snapshot.ai.providers.find((provider) => provider.id === configured.id);
        expect(updated).toMatchObject({name: '已配置厂商', model: 'one'});
        for (const field of ['maxTokens', 'contextWindow', 'temperature', 'thinkingMode']) {
            expect(updated).not.toHaveProperty(field);
        }
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        ai.dispose();
    });

    it.each([
        ['最大输出 Token', '4096.5', /最大输出 Token\s*必须为 1 至 10000000 的整数/],
        ['上下文窗口', '10000001', /上下文窗口必须为 1 至 10000000 的整数/],
        ['温度', '2.1', /温度必须为 0 至 2 之间的数值/],
    ])('rejects invalid %s without saving the provider', async (label, value, message) => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        const field = screen.getByRole('spinbutton', {name: label});
        fireEvent.change(field, {target: {value}});
        expect(field).toBeInvalid();
        fireEvent.submit(screen.getByRole('form', {name: 'AI 厂商配置'}));
        expect(await screen.findByRole('alert')).toHaveTextContent(message);
        expect(library.getView().snapshot.ai.providers).toEqual([]);
        ai.dispose();
    });

    it.each(['阿里云', 'aliyun'])('preserves an unset embedding model when opening and saving %s settings', async (name) => {
        const {library, ai, completion} = await setup();
        await ai.saveProvider({name, baseUrl: 'https://api.example.com/v1', model: 'chat-model'}, 'session-key');
        render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByLabelText('Embedding 模型')).toHaveValue('');
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        fireEvent.click(screen.getByRole('button', {name: '验证连接'}));
        await screen.findByText('连接验证成功。');
        expect(completion).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0].embeddingModel).toBeUndefined();
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        ai.dispose();
    });

    it('persists a separate embedding model and verifies its vector dimension', async () => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByLabelText('Embedding 模型'), {target: {value: 'text-embedding-v4'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0]).toMatchObject({
            model: 'user-selected-model',
            embeddingModel: 'text-embedding-v4'
        });
        vi.spyOn(ai, 'testEmbeddingConnection').mockResolvedValueOnce(1024);
        fireEvent.click(screen.getByRole('button', {name: '验证向量模型'}));
        await screen.findByText('向量模型验证成功，维度 1024。');
        ai.dispose();
    });

    it('saves and clears optional rerank settings and discards the old key after changing the endpoint', async () => {
        const {library, ai} = await setup();
        const saved = await ai.saveProvider({
            name: '兼容厂商',
            baseUrl: 'https://chat.example/v1',
            model: 'chat-model'
        }, 'old-key');
        const first = render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByLabelText('Rerank 模型')).toHaveValue('');
        expect(screen.getByLabelText('Rerank Base URL')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('Rerank 模型'), {target: {value: 'BAAI/bge-reranker-v2-m3'}});
        fireEvent.change(screen.getByLabelText('Rerank Base URL'), {target: {value: 'https://rank.example/v1/rerank'}});
        expect(screen.getByRole('button', {name: '验证连接'})).toBeDisabled();
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(ai.hasApiKey(saved.id)).toBe(false);
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        expect(library.getView().snapshot.ai.providers[0]).toMatchObject({
            rerankModel: 'BAAI/bge-reranker-v2-m3', rerankBaseUrl: 'https://rank.example/v1/rerank',
        });

        first.unmount();
        render(<AiSettings library={library} ai={ai}/>);
        const model = screen.getByLabelText('Rerank 模型');
        const baseUrl = screen.getByLabelText('Rerank Base URL');
        expect(model).toHaveValue('BAAI/bge-reranker-v2-m3');
        expect(baseUrl).toHaveValue('https://rank.example/v1/rerank');
        fireEvent.change(model, {target: {value: ''}});
        fireEvent.change(baseUrl, {target: {value: ''}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0]).not.toHaveProperty('rerankModel');
        expect(library.getView().snapshot.ai.providers[0]).not.toHaveProperty('rerankBaseUrl');
        ai.dispose();
    });

    it('configures cloud vector retrieval without persisting its token and forgets the token on endpoint change', async () => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        const backends = within(screen.getByRole('group', {name: '向量检索位置'}));
        expect(backends.getByRole('button', {name: /本地 SQLite/, pressed: true})).toBeInTheDocument();
        fireEvent.click(backends.getByRole('button', {name: /云端 Milvus/}));
        expect(backends.getByRole('button', {name: /云端 Milvus/, pressed: true})).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Milvus 服务地址'), {target: {value: 'https://milvus.example.test/'}});
        fireEvent.change(screen.getByLabelText('Milvus 访问令牌'), {target: {value: 'private-vector-token'}});
        fireEvent.click(screen.getByRole('button', {name: '保存检索设置'}));
        await screen.findByText('知识库检索设置已保存。');
        expect(library.getView().snapshot.ai.knowledge).toEqual({
            backend: 'milvus',
            milvusUrl: 'https://milvus.example.test'
        });
        expect(JSON.stringify(library.getView().snapshot)).not.toContain('private-vector-token');
        expect(ai.getView().milvusReady).toBe(true);
        fireEvent.change(screen.getByLabelText('Milvus 服务地址'), {target: {value: 'https://other-milvus.example.test/'}});
        fireEvent.click(screen.getByRole('button', {name: '保存检索设置'}));
        await waitFor(() => expect(ai.getView().milvusReady).toBe(false));
        ai.dispose();
    });
    it('saves provider settings and keeps the default session key masked and out of persistence', async () => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        expect(screen.getByLabelText('模型名称')).toHaveValue('');
        fillProvider();
        expect(screen.getByLabelText('API Key')).toHaveAttribute('type', 'password');
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        const provider = library.getView().snapshot.ai.providers[0];
        expect(provider).toMatchObject({name: '我的兼容厂商', model: 'user-selected-model', savedKey: null});
        expect(ai.hasApiKey(provider.id)).toBe(true);
        expect(screen.getByLabelText('API Key')).toHaveValue('');
        expect(JSON.stringify(library.getView().snapshot)).not.toContain('private-session-key');
        expect(screen.getByText(/论文摘录/)).toBeInTheDocument();
        ai.dispose();
    });

    it('serializes provider saves and redacts trimmed credentials from failures', async () => {
        const {library, ai} = await setup();
        let fail!: (error: Error) => void;
        const pending = new Promise<never>((_resolve, reject) => {
            fail = reject;
        });
        const save = vi.spyOn(ai, 'saveProvider').mockReturnValueOnce(pending);
        render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByLabelText('API Key'), {target: {value: ' private-session-key '}});
        const form = screen.getByRole('form', {name: 'AI 厂商配置'});
        fireEvent.submit(form);
        fireEvent.submit(form);
        expect(save).toHaveBeenCalledOnce();
        expect(screen.getByRole('button', {name: '新增厂商'})).toBeDisabled();
        fail(new Error('磁盘写入失败：private-session-key'));
        expect(await screen.findByRole('alert')).toHaveTextContent('磁盘写入失败：••••');
        expect(screen.getByRole('button', {name: '新增厂商'})).toBeEnabled();
        expect(screen.queryByText('厂商配置已保存。')).not.toBeInTheDocument();
        expect(screen.queryByText('private-session-key')).not.toBeInTheDocument();
        expect(library.getView().snapshot.ai.providers).toEqual([]);
        ai.dispose();
    });

    it('requires a strong save password and stores only the encrypted key', async () => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByLabelText('密钥保存方式'), {target: {value: 'password'}});
        fireEvent.change(screen.getByLabelText('密钥保存密码'), {target: {value: 'short'}});
        fireEvent.submit(screen.getByRole('form', {name: 'AI 厂商配置'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('至少 8');
        fireEvent.change(screen.getByLabelText('密钥保存密码'), {target: {value: 'private password'}});
        expect(screen.getByLabelText('密钥保存密码')).toHaveAttribute('type', 'password');
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(library.getView().snapshot.ai.providers[0].savedKey).not.toBeNull();
        expect(JSON.stringify(library.getView().snapshot)).not.toContain('private-session-key');
        expect(screen.queryByLabelText('密钥保存密码')).not.toBeInTheDocument();
        ai.dispose();
    });

    it.each(['device', 'password'] as const)('requires a key when %s persistence is explicitly selected', async (mode) => {
        const {library, ai} = await setup();
        render(<AiSettings library={library} ai={ai}/>);
        fillProvider();
        fireEvent.change(screen.getByLabelText('API Key'), {target: {value: ''}});
        fireEvent.change(screen.getByLabelText('密钥保存方式'), {target: {value: mode}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('保存密钥前请先输入 API Key。');
        expect(library.getView().snapshot.ai.providers).toEqual([]);
        ai.dispose();
    });

    it('unlocks saved keys, validates the selected provider and forgets secrets', async () => {
        const {library, ai: previous, completion} = await setup();
        const provider = await previous.saveProvider({
            name: '兼容服务',
            baseUrl: 'https://api.example.com/v1',
            model: 'chosen-model'
        }, 'stored-secret', 'saved password');
        previous.dispose();
        const ai = new AiService(library, completion);
        render(<AiSettings library={library} ai={ai}/>);
        const providers = within(screen.getByRole('group', {name: '选择厂商配置'}));
        expect(providers.getByRole('button', {name: /兼容服务.*待解锁/})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '验证连接'})).toBeDisabled();
        expect(screen.getByLabelText('导入后自动 AI 补全与分类')).toBeDisabled();
        expect(screen.getByLabelText('密钥解锁密码')).toHaveAttribute('type', 'password');
        fireEvent.change(screen.getByLabelText('密钥解锁密码'), {target: {value: 'saved password'}});
        fireEvent.click(screen.getByRole('button', {name: '解锁密钥'}));
        await screen.findByText('密钥已解锁，仅在当前会话可用。');
        expect(providers.getByRole('button', {name: /兼容服务.*已就绪/})).toBeInTheDocument();
        expect(ai.hasApiKey(provider.id)).toBe(true);
        fireEvent.click(screen.getByRole('button', {name: '验证连接'}));
        await screen.findByText('连接验证成功。');
        expect(completion).toHaveBeenCalledWith(expect.objectContaining({id: provider.id}), 'stored-secret', expect.any(Array), expect.any(Object));
        fireEvent.click(screen.getByRole('button', {name: '忘记密钥'}));
        await screen.findByText('会话密钥、本机密钥和加密保存的密钥均已清除。');
        expect(ai.hasApiKey(provider.id)).toBe(false);
        expect(library.getView().snapshot.ai.providers[0].savedKey).toBeNull();
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        ai.dispose();
    });

    it('clears old credentials when an endpoint changes and supports explicit auto-enrichment', async () => {
        const {library, ai} = await setup();
        const provider = await ai.saveProvider({
            name: '原服务',
            baseUrl: 'https://api.example.com/v1',
            model: 'chosen-model'
        }, 'original-key');
        render(<AiSettings library={library} ai={ai}/>);
        fireEvent.click(screen.getByLabelText('导入后自动 AI 补全与分类'));
        await waitFor(() => expect(library.getView().snapshot.ai.autoEnrich).toBe(true));
        fireEvent.change(screen.getByLabelText('Base URL'), {target: {value: 'https://another.example/v1'}});
        fireEvent.click(screen.getByRole('button', {name: '保存厂商配置'}));
        await screen.findByText('厂商配置已保存。');
        expect(ai.hasApiKey(provider.id)).toBe(false);
        expect(screen.getByRole('button', {name: '验证连接'})).toBeEnabled();
        ai.dispose();
    });

    it('switches between providers and deletes the selected configuration through the service', async () => {
        const {library, ai} = await setup();
        const first = await ai.saveProvider({
            name: '第一家',
            baseUrl: 'https://one.example/v1',
            model: 'first-model'
        }, 'first-key');
        const second = await ai.saveProvider({
            name: '第二家',
            baseUrl: 'https://two.example/v1',
            model: 'second-model'
        }, 'second-key');
        render(<AiSettings library={library} ai={ai}/>);
        const providers = within(screen.getByRole('group', {name: '选择厂商配置'}));
        fireEvent.click(providers.getByRole('button', {name: /第二家/}));
        expect(screen.getByLabelText('模型名称')).toHaveValue('second-model');
        expect(screen.getByLabelText('API Key')).toHaveValue('');
        fireEvent.click(screen.getByRole('button', {name: '设为当前厂商'}));
        await screen.findByText('已切换当前 AI 厂商。');
        expect(library.getView().snapshot.ai.activeProviderId).toBe(second.id);
        fireEvent.click(screen.getByRole('button', {name: '删除厂商'}));
        await screen.findByText('厂商配置已删除。');
        expect(library.getView().snapshot.ai.providers.map((provider) => provider.id)).toEqual([first.id]);
        expect(ai.hasApiKey(second.id)).toBe(false);
        const add = providers.getByRole('button', {name: '新增厂商', pressed: true});
        fireEvent.click(add);
        expect(screen.getByLabelText('厂商名称')).toHaveFocus();
        expect(screen.getByLabelText('厂商名称')).toHaveValue('');
        ai.dispose();
    });
});
