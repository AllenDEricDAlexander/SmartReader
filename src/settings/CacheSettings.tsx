import {invoke} from '@tauri-apps/api/core';
import {open} from '@tauri-apps/plugin-dialog';
import {AlertTriangle, Check, FileText, FolderOpen, HardDrive, History, Layers, Loader2, RotateCcw, Trash2} from 'lucide-react';
import {useEffect, useId, useRef, useState} from 'react';
import {LibraryDialog} from '../library/LibraryDialog';
import type {CacheStats} from '../persistence/persistenceApi';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import {SettingsBadge, SettingsGroup, SettingsRow} from './SettingsPrimitives';
import './cacheSettings.css';

type CacheSettingsProps = {
    openSessionCount: number;
    recentDocumentCount: number;
    cacheStats?: CacheStats;
};

type StorageLocation = {
    directory: string;
    defaultDirectory: string;
    databaseBytes: number;
    fileCount: number;
    cacheBytes: number;
    isDefault: boolean;
    cleanupPending: boolean;
};

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

function formatBytes(bytes: number) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), BYTE_UNITS.length - 1);
    const value = bytes / 1024 ** unitIndex;
    return `${Number.isInteger(value) ? String(value) : value.toFixed(2)} ${BYTE_UNITS[unitIndex]}`;
}

export function CacheSettings({
                                  openSessionCount,
                                  recentDocumentCount,
                                  cacheStats = {usedBytes: 0, totalBytes: 0, fileCount: 0},
                              }: CacheSettingsProps) {
    const cleanupHelpId = useId();
    const desktop = isTauriRuntimeAvailable();
    const [location, setLocation] = useState<StorageLocation | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [loadAttempt, setLoadAttempt] = useState(0);
    useEffect(() => {
        if (!desktop) return;
        let active = true;
        void invoke<StorageLocation>('storage_location').then(location => {
            if (active) setLocation(location);
        }).catch(() => {
            if (active) setLoadFailed(true);
        });
        return () => { active = false; };
    }, [desktop, loadAttempt]);

    const usedBytes = location?.cacheBytes ?? cacheStats.usedBytes;
    const fileCount = location?.fileCount ?? cacheStats.fileCount;
    const usage = cacheStats.totalBytes > 0 ? usedBytes / cacheStats.totalBytes * 100 : 0;
    const usagePercent = Number.isFinite(usage) ? Math.min(Math.max(Math.round(usage), 0), 100) : 0;

    return (
        <>
            {desktop && <StoragePathSettings location={location} loadFailed={loadFailed} onChange={setLocation}
                                             onRetry={() => {
                                                 setLoadFailed(false);
                                                 setLoadAttempt(attempt => attempt + 1);
                                             }}/>}
            <SettingsGroup title="存储用量" description="查看本地磁盘缓存的已用空间与容量上限。">
                <div className="settings-storage-summary" role="group" aria-label="本地缓存">
                    <div className="settings-storage-header">
                        <strong>{formatBytes(usedBytes)} / {formatBytes(cacheStats.totalBytes)}</strong>
                        <SettingsBadge tone="primary">{usagePercent}%</SettingsBadge>
                    </div>
                    <div
                        className="settings-storage-progress"
                        role="progressbar"
                        aria-label="本地缓存使用量"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={usagePercent}
                    >
                        <span style={{width: `${usagePercent}%`}}/>
                    </div>
                    <span className="settings-storage-caption">已缓存 {fileCount} 个文件</span>
                </div>
            </SettingsGroup>
            <dl className="settings-cache-metrics" aria-label="缓存指标">
                <div className="settings-cache-metric">
                    <dt><Layers size={15} aria-hidden="true"/>Blob URL 内存缓存</dt>
                    <dd>
                        <strong>{openSessionCount} 个活动阅读会话</strong>
                        <small>关闭标签页或退出工作台时释放。</small>
                    </dd>
                </div>
                <div className="settings-cache-metric">
                    <dt><FileText size={15} aria-hidden="true"/>PDF 字节缓存</dt>
                    <dd>
                        <strong>内存 LRU · 128 MB 上限</strong>
                        <small>用于重新打开本次运行期间读取过的桌面文件。</small>
                    </dd>
                </div>
                <div className="settings-cache-metric">
                    <dt><History size={15} aria-hidden="true"/>最近文档索引</dt>
                    <dd>
                        <strong>{recentDocumentCount} 条记录</strong>
                        <small>由本地持久层维护。</small>
                    </dd>
                </div>
            </dl>
            <SettingsGroup title="缓存管理">
                <SettingsRow title="磁盘缓存"
                             description={<span id={cleanupHelpId}>当前版本暂不支持手动清理磁盘缓存。</span>}>
                    <button type="button" disabled aria-describedby={cleanupHelpId}>
                        <Trash2 size={14} aria-hidden="true"/>
                        清理磁盘缓存
                    </button>
                </SettingsRow>
            </SettingsGroup>
        </>
    );
}

function StoragePathSettings({location, loadFailed, onChange, onRetry}: {
    location: StorageLocation | null;
    loadFailed: boolean;
    onChange(location: StorageLocation): void;
    onRetry(): void;
}) {
    const [target, setTarget] = useState<string | null>(null);
    const [operation, setOperation] = useState<'picking' | 'moving' | null>(null);
    const [notice, setNotice] = useState<{tone: 'error' | 'success' | 'neutral'; text: string} | null>(null);
    const operationRef = useRef(false);
    const moving = operation === 'moving';

    function selectTarget(directory: string) {
        if (directory === location?.directory) {
            setNotice({tone: 'neutral', text: '已在使用这个文件夹。'});
            return;
        }
        setNotice(null);
        setTarget(directory);
    }

    async function chooseDirectory() {
        if (operationRef.current) return;
        operationRef.current = true;
        setOperation('picking');
        try {
            const directory = await open({directory: true, multiple: false});
            if (directory) selectTarget(directory);
        } catch {
            setNotice({tone: 'error', text: '无法打开文件夹选择窗口，请重试。'});
        } finally {
            operationRef.current = false;
            setOperation(null);
        }
    }

    async function moveStorage() {
        if (!target || operationRef.current) return;
        operationRef.current = true;
        setOperation('moving');
        setNotice(null);
        try {
            const next = await invoke<StorageLocation>('move_storage', {directory: target});
            onChange(next);
            setTarget(null);
            setNotice(next.directory === location?.directory
                ? {tone: 'neutral', text: '已在使用这个文件夹。'}
                : {tone: 'success', text: '迁移完成，已使用新的存储位置。'});
        } catch (error) {
            setNotice({tone: 'error', text: typeof error === 'string' && error.trim()
                ? error
                : '无法迁移数据。请检查目标文件夹的可写权限、剩余空间和同名文件，再重试。'});
        } finally {
            operationRef.current = false;
            setOperation(null);
        }
    }

    function dismissConfirmation() {
        if (operationRef.current) return;
        setTarget(null);
        setNotice(null);
    }

    const feedback = notice && <p role={notice.tone === 'error' ? 'alert' : 'status'}
                                  className="settings-storage-notice" data-tone={notice.tone}>
        {notice.tone === 'success' && <Check size={15} aria-hidden="true"/>}{notice.text}
    </p>;

    return <SettingsGroup title="存储位置" description="更改文件夹时，SmartReader 会自动迁移本地数据库和磁盘缓存。">
        {location ? <>
            <div className="settings-storage-location">
                <span className="settings-storage-icon"><HardDrive size={20} aria-hidden="true"/></span>
                <div className="settings-storage-location-body">
                    <div className="settings-storage-location-title">
                        <strong>当前文件夹</strong>
                        <SettingsBadge tone={location.isDefault ? 'neutral' : 'primary'}>
                            {location.isDefault ? '系统默认' : '自定义'}
                        </SettingsBadge>
                    </div>
                    <span className="settings-storage-path" title={location.directory}>{location.directory}</span>
                    <dl className="settings-storage-breakdown">
                        <div><dt>本地数据库</dt><dd>{formatBytes(location.databaseBytes)}</dd></div>
                        <div><dt>磁盘缓存</dt><dd>{formatBytes(location.cacheBytes)} · {location.fileCount} 个文件</dd></div>
                    </dl>
                </div>
            </div>
            <div className="settings-storage-controls">
                <small>请选择可信的本地文件夹，避开临时清理、网络和同步目录。</small>
                <div className="settings-storage-buttons">
                    {!location.isDefault && <button type="button" disabled={Boolean(operation)}
                                                    onClick={() => selectTarget(location.defaultDirectory)}>
                        <RotateCcw size={14} aria-hidden="true"/>恢复默认位置
                    </button>}
                    <button type="button" className="primary-action" disabled={Boolean(operation)} onClick={() => void chooseDirectory()}>
                        <FolderOpen size={15} aria-hidden="true"/>选择文件夹
                    </button>
                </div>
            </div>
            {!target && feedback}
            {location.cleanupPending && <p className="settings-storage-notice" data-tone="warning" role="status">
                <AlertTriangle size={16} aria-hidden="true"/>新位置已启用，原位置仍有文件未清理。
            </p>}
            {target && <LibraryDialog title="确认迁移本地数据" busy={moving} onClose={dismissConfirmation}>
                <div className="settings-storage-confirm">
                    <p>将本地数据库和磁盘缓存迁至所选文件夹。数据库包含文献库、笔记、设置及已保存的 AI 密钥。磁盘上的原始 PDF 保留在原位置。</p>
                    <dl>
                        <div><dt>目标文件夹</dt><dd className="settings-storage-path">{target}</dd></div>
                        <div><dt>预计迁移量</dt><dd>{formatBytes(location.databaseBytes + location.cacheBytes)}</dd></div>
                    </dl>
                    {moving && <p role="status" className="settings-storage-notice" data-tone="neutral">
                        <Loader2 size={16} aria-hidden="true" className="settings-storage-spinner"/>正在迁移，请保持 SmartReader 运行。
                    </p>}
                    {feedback}
                    <div className="settings-storage-buttons">
                        <button type="button" data-autofocus disabled={moving} onClick={dismissConfirmation}>取消</button>
                        <button type="button" className="primary-action" disabled={moving} onClick={() => void moveStorage()}>
                            {moving ? '迁移中…' : '开始迁移'}
                        </button>
                    </div>
                </div>
            </LibraryDialog>}
        </> : <div className="settings-storage-controls">
            {loadFailed ? <>
                <p role="alert">无法读取当前存储位置。</p>
                <button type="button" onClick={onRetry}>重试</button>
            </> : <p role="status">正在读取存储位置…</p>}
        </div>}
    </SettingsGroup>;
}
