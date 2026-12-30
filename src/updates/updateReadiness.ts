import {createContext, useContext, useLayoutEffect} from 'react';
import {useStableCallback} from '../reader/hooks/useStableCallback';

export type UpdateBlocker = () => string | undefined;
export const UpdateReadinessContext = createContext<Set<UpdateBlocker> | null>(null);

/** Workspace owners inspect their existing state when an update is requested,
 * including drafts in hidden tabs. Registration follows the component lifetime. */
export function useUpdateBlocker(readBlocker: UpdateBlocker) {
    const blockers = useContext(UpdateReadinessContext);
    const read = useStableCallback(readBlocker);
    useLayoutEffect(() => {
        blockers?.add(read);
        return () => { blockers?.delete(read); };
    }, [blockers, read]);
}

type UpdatePreparation = {
    blockers: Iterable<UpdateBlocker>;
    flushBooks(): Promise<unknown>;
    flushAssistant?(): Promise<void>;
    flushCheckpoints(): Promise<void>;
    flushPersistence?(): Promise<void>;
    flushLibrary?(): Promise<void>;
};

/** Runs immediately before native installation. A failed write or a retained
 * draft must prevent installation and leave the existing workbench open. */
export async function prepareUpdateInstall({blockers, flushBooks, flushAssistant, flushCheckpoints,
    flushPersistence, flushLibrary}: UpdatePreparation): Promise<void> {
    function checkBlockers() {
        for (const blocker of blockers) {
            let reason;
            try {
                reason = blocker();
            } catch {
                throw new Error('无法确认当前工作是否已保存，请重试更新。');
            }
            if (reason) throw new Error(reason);
        }
    }
    async function save(write: (() => Promise<unknown>) | undefined, message: string) {
        try {
            await write?.();
        } catch {
            throw new Error(message);
        }
    }

    checkBlockers();
    await save(flushBooks, '书稿保存失败。请处理书稿中的保存错误后重试更新。');
    await save(flushAssistant, 'AI 会话保存失败。请处理聊天记录中的保存错误后重试更新。');
    await save(flushCheckpoints, '阅读会话或进度保存失败，请重试更新。');
    await save(flushPersistence, '阅读记录保存失败，请重试更新。');
    await save(flushLibrary, '文献库保存失败，请重试更新。');
    checkBlockers();
}
