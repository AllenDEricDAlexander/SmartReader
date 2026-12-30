import {describe, expect, it, vi} from 'vitest';
import {prepareUpdateInstall, type UpdateBlocker} from './updateReadiness';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return {promise, resolve};
}

function stages(blockers: Iterable<UpdateBlocker> = []) {
    return {
        blockers,
        flushBooks: vi.fn(async () => undefined),
        flushAssistant: vi.fn(async () => undefined),
        flushCheckpoints: vi.fn(async () => undefined),
        flushPersistence: vi.fn(async () => undefined),
        flushLibrary: vi.fn(async () => undefined),
    };
}

describe('update preparation', () => {
    it('waits for every writer before installation, in the order the downstream persistence requires', async () => {
        const order: string[] = [];
        const pending = deferred();
        const actual = stages();
        actual.flushBooks.mockImplementation(async () => {
            order.push('books');
            await pending.promise;
        });
        actual.flushAssistant.mockImplementation(async () => { order.push('assistant'); });
        actual.flushCheckpoints.mockImplementation(async () => { order.push('checkpoints'); });
        actual.flushPersistence.mockImplementation(async () => { order.push('persistence'); });
        actual.flushLibrary.mockImplementation(async () => { order.push('library'); });
        const operation = prepareUpdateInstall(actual).then(() => order.push('install'));
        expect(order).toEqual(['books']);
        pending.resolve();
        await operation;
        expect(order).toEqual(['books', 'assistant', 'checkpoints', 'persistence', 'library', 'install']);
    });

    it.each([
        ['flushBooks', '书稿保存失败'],
        ['flushAssistant', 'AI 会话保存失败'],
        ['flushCheckpoints', '阅读会话或进度保存失败'],
        ['flushPersistence', '阅读记录保存失败'],
        ['flushLibrary', '文献库保存失败'],
    ] as const)('blocks installation on %s without propagating the underlying error', async (name, message) => {
        const actual = stages();
        const install = vi.fn();
        actual[name].mockRejectedValueOnce(new Error('synthetic private payload'));
        await expect(prepareUpdateInstall(actual).then(install)).rejects.toThrow(message);
        expect(install).not.toHaveBeenCalled();
        await expect(prepareUpdateInstall(actual).then(install)).resolves.toBeUndefined();
        expect(install).toHaveBeenCalledOnce();
    });

    it('rejects unsaved edits before writes and rechecks activity before installing', async () => {
        let reason: string | undefined = '请先保存草稿。';
        const actual = stages([() => reason]);
        await expect(prepareUpdateInstall(actual)).rejects.toThrow('请先保存草稿。');
        expect(actual.flushBooks).not.toHaveBeenCalled();
        reason = undefined;
        actual.flushLibrary.mockImplementation(async () => { reason = '请等待当前任务完成。'; });
        await expect(prepareUpdateInstall(actual)).rejects.toThrow('请等待当前任务完成。');
    });
});
