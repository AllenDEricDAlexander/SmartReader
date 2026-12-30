import {CheckCircle2, CircleArrowUp, ExternalLink, LoaderCircle, X} from 'lucide-react';
import {createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {HomeActionNotice} from '../home/HomeActionNotice';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {useStableCallback} from '../reader/hooks/useStableCallback';
import {desktopUpdateApi, type UpdateApi, UpdateError, type UpdateInfo, type UpdateProgress} from './updateApi';
import './updates.css';

type UpdateState =
    | {stage: 'idle' | 'checking' | 'latest'}
    | {stage: 'check-error'; message: string}
    | {stage: 'available' | 'ready'; info: UpdateInfo; message?: string}
    | {stage: 'downloading' | 'cancelling'; info: UpdateInfo; progress: UpdateProgress; message?: string}
    | {stage: 'preparing' | 'installing'; info: UpdateInfo};

type UpdateContextValue = {
    open(): void;
    ready: boolean;
};

const UpdateContext = createContext<UpdateContextValue | null>(null);

export function useUpdateCheck() {
    return useContext(UpdateContext);
}

type UpdateProviderProps = {
    children: ReactNode;
    prepareToInstall(): Promise<void>;
    /** Undefined until the saved preferences have been read. */
    checkOnStartup?: boolean;
    api?: UpdateApi;
};

function updateMessage(error: unknown, fallback: string) {
    return error instanceof UpdateError && error.message ? error.message : fallback;
}

function formatBytes(bytes: number | null): string {
    if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '未知';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
    return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

function formatDate(date: string | null): string {
    if (!date) return '未提供';
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? '未提供' : parsed.toLocaleDateString('zh-CN');
}

function ReleaseDetails({info}: {info: UpdateInfo}) {
    return (
        <>
            <dl className="update-release-details">
                <div><dt>当前版本</dt><dd>{info.currentVersion}</dd></div>
                <div><dt>最新版本</dt><dd className="update-release-version">{info.version}</dd></div>
                <div><dt>发布日期</dt><dd>{formatDate(info.publishedAt)}</dd></div>
                <div><dt>安装包大小</dt><dd>{formatBytes(info.size)}</dd></div>
            </dl>
            <div className="update-release-notes">
                <h3>更新说明</h3>
                {info.notes?.trim() ? (
                    <pre tabIndex={0} role="region" aria-label="更新说明">{info.notes}</pre>
                ) : <p>本次发布未附更新说明。</p>}
            </div>
        </>
    );
}

function DownloadProgress({progress}: {progress: UpdateProgress}) {
    const received = Math.max(0, Number.isFinite(progress.received) ? progress.received : 0);
    const total = progress.total !== null && Number.isFinite(progress.total) && progress.total > 0
        ? progress.total : null;
    const percentage = total === null ? null : Math.min(100, Math.floor(received / total * 100));
    return (
        <div className="update-download-progress">
            <div>
                <span>已接收 {formatBytes(received)}{total === null ? '' : ` / ${formatBytes(total)}`}</span>
                {percentage !== null ? <strong>{percentage}%</strong> : null}
            </div>
            <progress aria-label="更新下载进度"
                      max={total ?? undefined}
                      value={total === null ? undefined : Math.min(received, total)}/>
        </div>
    );
}

function StartupUpdateNotice({version, onOpen, onDismiss}: {
    version: string;
    onOpen(): void;
    onDismiss(): void;
}) {
    const previousFocus = useRef<HTMLElement | null>(null);
    const finish = (action: () => void) => {
        // The notice disappears on either action. Give the details dialog a
        // persistent element to restore when the reader closes it.
        if (previousFocus.current?.isConnected) previousFocus.current.focus({preventScroll: true});
        action();
    };
    return (
        <div className="update-startup-notice"
             onFocusCapture={event => {
                 const from = event.relatedTarget;
                 if (from instanceof HTMLElement && !event.currentTarget.contains(from)) previousFocus.current = from;
             }}
             onKeyDown={event => {
                 if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                 event.stopPropagation();
                 event.preventDefault();
                 finish(onDismiss);
             }}>
            <CircleArrowUp size={19} aria-hidden="true"/>
            <span role="status">发现新版本 <strong>{version}</strong></span>
            <button type="button" className="update-view" aria-haspopup="dialog" onClick={() => finish(onOpen)}>
                查看更新
            </button>
            <button type="button" className="update-dismiss" aria-label="关闭更新提示" onClick={() => finish(onDismiss)}>
                <X size={16} aria-hidden="true"/>
            </button>
        </div>
    );
}

export function UpdateProvider({children, prepareToInstall, checkOnStartup, api}: UpdateProviderProps) {
    const updateApi = api ?? (isTauriRuntimeAvailable() ? desktopUpdateApi : null);
    const [state, setState] = useState<UpdateState>({stage: 'idle'});
    const stateRef = useRef(state);
    const operationRef = useRef(0);
    const downloadRef = useRef<Promise<void> | null>(null);
    const pendingDiscard = useRef<Promise<void> | null>(null);
    const usedApiRef = useRef(false);
    const startupHandled = useRef(false);

    const [visible, setVisible] = useState(false);
    const visibleRef = useRef(false);
    const workspaceRef = useRef<HTMLDivElement>(null);
    const [releaseError, setReleaseError] = useState<string | null>(null);
    const [openingReleases, setOpeningReleases] = useState(false);
    const releaseRequestRef = useRef(0);
    const openingReleasesRef = useRef(false);

    const transition = (next: UpdateState) => {
        stateRef.current = next;
        setState(next);
    };

    useLayoutEffect(() => {
        if (!updateApi) return;
        const modalKeys = new Set(['Tab', 'Escape', 'Enter', ' ', 'ArrowUp', 'ArrowDown',
            'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
        const guardShortcuts = (event: KeyboardEvent) => {
            if (!visibleRef.current) return;
            const inDialog = event.target instanceof Element && event.target.closest('.update-dialog');
            if (!inDialog || event.ctrlKey || event.metaKey || event.altKey || !modalKeys.has(event.key)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        };
        const guardFocus = (event: FocusEvent) => {
            if (!visibleRef.current || !(event.target instanceof Element)
                || event.target.closest('.update-dialog')) return;
            document.querySelector<HTMLElement>('.update-dialog')?.focus();
        };
        window.addEventListener('keydown', guardShortcuts, true);
        window.addEventListener('focusin', guardFocus, true);
        return () => {
            window.removeEventListener('keydown', guardShortcuts, true);
            window.removeEventListener('focusin', guardFocus, true);
            operationRef.current += 1;
            releaseRequestRef.current += 1;
            if (usedApiRef.current && stateRef.current.stage !== 'installing') {
                void updateApi.discard().catch(() => undefined);
            }
        };
    }, [updateApi]);

    useLayoutEffect(() => {
        const workspace = workspaceRef.current;
        if (visible) workspace?.setAttribute('inert', '');
        return () => workspace?.removeAttribute('inert');
    }, [visible]);

    const check = useStableCallback(async (discardFirst = false) => {
        if (!updateApi || !['idle', 'check-error', 'available', 'ready'].includes(stateRef.current.stage)) return;
        startupHandled.current = true;
        const operation = ++operationRef.current;
        usedApiRef.current = true;
        setReleaseError(null);
        transition({stage: 'checking'});
        try {
            // Tauri IPC calls can arrive out of order. A late opt-out discard
            // must not cancel the user's next manual check.
            if (pendingDiscard.current) await pendingDiscard.current;
            else if (discardFirst) await updateApi.discard();
            if (operation !== operationRef.current) return;
            const info = await updateApi.check();
            if (operation !== operationRef.current) return;
            // A manual check can join a pending startup request. Only the manual
            // dialog needs to report an error or an up-to-date installation.
            transition(info ? {stage: 'available', info} : {stage: visibleRef.current ? 'latest' : 'idle'});
        } catch (error) {
            if (operation !== operationRef.current) return;
            transition(visibleRef.current
                ? {stage: 'check-error', message: updateMessage(error, '检查更新失败，请重试。')}
                : {stage: 'idle'});
        }
    });

    useEffect(() => {
        if (!updateApi || checkOnStartup === undefined) return;
        if (!checkOnStartup) {
            // Enabling the preference later takes effect on the next launch.
            startupHandled.current = true;
            const stage = stateRef.current.stage;
            if (!visibleRef.current && (stage === 'checking' || stage === 'available')) {
                operationRef.current++;
                transition({stage: 'idle'});
                usedApiRef.current = false;
                const discard = updateApi.discard();
                pendingDiscard.current = discard;
                const clear = () => { pendingDiscard.current = null; };
                void discard.then(clear, clear);
            }
            return;
        }
        if (startupHandled.current) return;
        let cancelled = false;
        // StrictMode can retire the first mount before the first IPC call.
        queueMicrotask(() => {
            if (!cancelled && !startupHandled.current) void check();
        });
        return () => { cancelled = true; };
    }, [check, checkOnStartup, updateApi]);

    if (!updateApi) return <UpdateContext.Provider value={null}>{children}</UpdateContext.Provider>;

    const open = () => {
        if (visibleRef.current) return;
        // A startup offer must not provide a way around an existing modal's
        // busy guard (for example, while moving the library to a new disk).
        if (document.querySelector(':is(dialog[open], [aria-modal="true"]):not([hidden], [hidden] *)')) return;
        visibleRef.current = true;
        setReleaseError(null);
        setVisible(true);
        if (stateRef.current.stage === 'idle') void check();
    };

    const close = () => {
        const current = stateRef.current.stage;
        if (!['latest', 'check-error', 'available', 'ready'].includes(current)) return;
        visibleRef.current = false;
        workspaceRef.current?.removeAttribute('inert');
        releaseRequestRef.current += 1;
        openingReleasesRef.current = false;
        setOpeningReleases(false);
        setReleaseError(null);
        if (current !== 'ready') transition({stage: 'idle'});
        setVisible(false);
    };

    const download = async () => {
        const current = stateRef.current;
        if (current.stage !== 'available') return;
        const operation = ++operationRef.current;
        const info = current.info;
        transition({stage: 'downloading', info, progress: {received: 0, total: info.size}});
        let request: Promise<void> | undefined;
        try {
            request = updateApi.download(info.version, (progress) => {
                if (operation === operationRef.current && stateRef.current.stage === 'downloading') {
                    transition({stage: 'downloading', info, progress});
                }
            });
            downloadRef.current = request;
            await request;
            if (operation === operationRef.current) transition({stage: 'ready', info});
        } catch (error) {
            if (operation === operationRef.current) {
                transition({stage: 'available', info, message: updateMessage(error, '下载更新失败，请重试。')});
            }
        } finally {
            if (downloadRef.current === request) downloadRef.current = null;
        }
    };

    const cancel = async () => {
        const current = stateRef.current;
        if (current.stage !== 'downloading') return;
        const operation = ++operationRef.current;
        const {info, progress} = current;
        const request = downloadRef.current;
        transition({stage: 'cancelling', info, progress});
        try {
            await updateApi.cancel();
            await request?.catch(() => undefined);
            if (operation === operationRef.current) transition({stage: 'available', info, message: '已取消下载。'});
        } catch (error) {
            if (operation !== operationRef.current) return;
            transition({
                stage: 'cancelling', info, progress,
                message: updateMessage(error, '取消下载失败，正在等待下载结束。'),
            });
            // A failed cancel may have raced with a completed, verified download.
            let completed = false;
            try {
                await request;
                completed = true;
            } catch {
                // Download failed after cancellation was requested.
            }
            if (operation === operationRef.current) {
                transition(completed ? {stage: 'ready', info} : {stage: 'available', info, message: '下载已结束，请重新下载。'});
            }
        }
    };

    const install = async () => {
        const current = stateRef.current;
        if (current.stage !== 'ready') return;
        const operation = ++operationRef.current;
        const info = current.info;
        transition({stage: 'preparing', info});
        try {
            await prepareToInstall();
        } catch (error) {
            if (operation === operationRef.current) {
                transition({
                    stage: 'ready', info,
                    message: error instanceof Error && error.message.trim()
                        ? error.message : '保存当前工作失败，请重试。',
                });
            }
            return;
        }
        if (operation !== operationRef.current) return;
        transition({stage: 'installing', info});
        try {
            await updateApi.install(info.version);
        } catch (error) {
            if (operation === operationRef.current) {
                transition({stage: 'check-error', message: updateMessage(error, '安装更新失败，请重新检查更新。')});
            }
        }
    };

    const openReleases = async () => {
        if (!visibleRef.current || openingReleasesRef.current ||
            !['latest', 'check-error', 'available', 'ready'].includes(stateRef.current.stage)) return;
        const request = ++releaseRequestRef.current;
        openingReleasesRef.current = true;
        setOpeningReleases(true);
        setReleaseError(null);
        try {
            await updateApi.openReleases();
        } catch (error) {
            if (request === releaseRequestRef.current) {
                setReleaseError(updateMessage(error, '打开 GitHub 发布页失败，请重试。'));
            }
        } finally {
            if (request === releaseRequestRef.current) {
                openingReleasesRef.current = false;
                setOpeningReleases(false);
            }
        }
    };

    const busy = ['checking', 'cancelling', 'preparing', 'installing'].includes(state.stage);
    let title = '';
    let message = '';
    let content: ReactNode;
    let confirmLabel: string | undefined;
    let confirm: (() => void) | undefined;
    let closeLabel = '关闭';
    let onClose = close;
    switch (state.stage) {
        case 'checking':
            title = '检查更新';
            message = '正在查询 GitHub 最新发布版本…';
            content = <div className="update-status" role="status"><LoaderCircle className="sr-spin" size={18}/>正在检查更新</div>;
            break;
        case 'latest':
            title = 'SmartReader 已是最新版本';
            message = '当前安装的版本已是最新发布的版本。';
            content = <div className="update-status update-success" role="status"><CheckCircle2 size={18}/>已完成检查</div>;
            break;
        case 'check-error':
            title = '更新失败';
            message = '请重新检查更新，或在 GitHub 查看发布信息。';
            confirmLabel = '重新检查';
            confirm = () => void check(true);
            break;
        case 'available':
            title = '发现新版本';
            message = '更新下载完成后，可选择安装并重启应用。';
            content = <>
                <ReleaseDetails info={state.info}/>
                {state.message && state.message !== '已取消下载。' ? (
                    <button type="button" className="update-recheck" onClick={() => {
                        if (stateRef.current.stage === 'available') void check(true);
                    }}>重新检查更新</button>
                ) : null}
            </>;
            closeLabel = '稍后更新';
            confirmLabel = '下载更新';
            confirm = () => void download();
            break;
        case 'downloading':
            title = '正在下载更新';
            message = `正在下载 SmartReader ${state.info.version}，完成后将验证安装包。`;
            content = <DownloadProgress progress={state.progress}/>;
            closeLabel = '取消下载';
            onClose = () => void cancel();
            break;
        case 'cancelling':
            title = '正在取消下载';
            message = '正在清理未完成的下载…';
            content = <DownloadProgress progress={state.progress}/>;
            closeLabel = '取消下载';
            break;
        case 'ready':
            title = '更新已下载';
            message = `SmartReader ${state.info.version} 安装包已通过校验。确认安装后应用将自动重启。`;
            content = <>
                <div className="update-status update-success" role="status"><CheckCircle2 size={18}/>安装包已就绪</div>
                <ReleaseDetails info={state.info}/>
                <button type="button" className="update-recheck" onClick={() => {
                    if (stateRef.current.stage === 'ready') void check(true);
                }}>丢弃安装包并重新检查</button>
            </>;
            closeLabel = '稍后安装';
            confirmLabel = '安装并重启';
            confirm = () => void install();
            break;
        case 'preparing':
            title = '正在准备安装';
            message = '正在保存当前工作，请稍候…';
            break;
        case 'installing':
            title = '正在安装更新';
            message = `SmartReader ${state.info.version} 安装后将自动重启，请稍候…`;
            break;
    }
    const stateMessage = 'message' in state && state.message;
    const canOpenReleases = !busy && state.stage !== 'downloading';

    return (
        <UpdateContext.Provider value={{open, ready: state.stage === 'ready'}}>
            <div className="update-workspace" ref={workspaceRef}>{children}</div>
            {!visible && state.stage === 'available' && checkOnStartup ? (
                <StartupUpdateNotice version={state.info.version} onOpen={open} onDismiss={close}/>
            ) : null}
            {visible && state.stage !== 'idle' ? (
                <HomeActionNotice title={title} message={message} className="update-dialog"
                    backdropClassName="update-dialog-backdrop" busy={busy} initialFocus="close"
                    dismissOnBackdrop={false} stopKeyboardPropagation
                    cancelLabel={closeLabel} onClose={onClose} confirmLabel={confirmLabel} onConfirm={confirm}
                    additionalActions={canOpenReleases ? (
                        <button type="button" className="update-releases-link"
                                disabled={openingReleases} onClick={() => void openReleases()}>
                            <ExternalLink size={14} aria-hidden="true"/>GitHub 发布页
                        </button>
                    ) : null}>
                    {content}
                    {stateMessage ? (
                        <p className={stateMessage === '已取消下载。' ? 'update-feedback' : 'update-feedback update-error'}
                           role={stateMessage === '已取消下载。' ? 'status' : 'alert'}>{stateMessage}</p>
                    ) : null}
                    {releaseError ? <p className="update-feedback update-error" role="alert">{releaseError}</p> : null}
                </HomeActionNotice>
            ) : null}
        </UpdateContext.Provider>
    );
}
