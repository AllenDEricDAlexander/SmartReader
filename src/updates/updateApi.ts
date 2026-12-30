import {Channel, invoke} from '@tauri-apps/api/core';

export type UpdateInfo = {
    currentVersion: string;
    version: string;
    notes: string | null;
    publishedAt: string | null;
    size: number | null;
};

export type UpdateProgress = {received: number; total: number | null};

export type UpdateApi = {
    check(): Promise<UpdateInfo | null>;
    download(version: string, onProgress: (value: UpdateProgress) => void): Promise<void>;
    cancel(): Promise<void>;
    discard(): Promise<void>;
    install(version: string): Promise<void>;
    openReleases(): Promise<void>;
};

const errorMessages = {
    network: '无法连接 GitHub，请检查网络后重试。',
    unavailable: '暂时无法获取更新文件，请稍后重试或前往 GitHub 发布页。',
    invalid: '更新清单与当前平台不匹配，请前往 GitHub 发布页查看。',
    integrity: '更新包校验未通过，已丢弃该文件。请重新检查更新。',
    cancelled: '已取消下载。',
    busy: '更新操作正在进行，请稍后再试。',
    stale: '更新信息已失效，请重新检查更新。',
    unsupported: '当前安装方式不支持应用内更新，请前往 GitHub 发布页。',
    installation: '安装失败，请检查可用空间与应用目录的写入权限，或手动安装。',
    browser: '无法打开系统浏览器，请检查默认浏览器设置。',
};

export class UpdateError extends Error {}

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
    try {
        return await invoke<T>(name, args);
    } catch (failure) {
        // Network and OS errors can contain local paths and signed redirect URLs.
        const message = typeof failure === 'string' && Object.hasOwn(errorMessages, failure)
            ? errorMessages[failure as keyof typeof errorMessages] : '更新操作失败，请稍后重试。';
        throw new UpdateError(message);
    }
}

export const desktopUpdateApi: UpdateApi = {
    check: () => command<UpdateInfo | null>('check_app_update'),
    download: (version, onProgress) => command<void>('download_app_update', {
        version, progress: new Channel<UpdateProgress>(onProgress),
    }),
    cancel: () => command<void>('cancel_app_update'),
    discard: () => command<void>('discard_app_update'),
    install: version => command<void>('install_app_update', {version}),
    openReleases: () => command<void>('open_app_releases'),
};
