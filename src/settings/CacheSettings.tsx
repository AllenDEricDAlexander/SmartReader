import {FileText, History, Layers, Trash2} from 'lucide-react';
import {useId} from 'react';
import type {CacheStats} from '../persistence/persistenceApi';
import {SettingsBadge, SettingsGroup, SettingsRow} from './SettingsPrimitives';

type CacheSettingsProps = {
    openSessionCount: number;
    recentDocumentCount: number;
    cacheStats?: CacheStats;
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
    const usage = cacheStats.totalBytes > 0 ? cacheStats.usedBytes / cacheStats.totalBytes * 100 : 0;
    const usagePercent = Number.isFinite(usage) ? Math.min(Math.max(Math.round(usage), 0), 100) : 0;

    return (
        <>
            <SettingsGroup title="存储用量" description="查看本地磁盘缓存的已用空间与容量上限。">
                <div className="settings-storage-summary" role="group" aria-label="本地缓存">
                    <div className="settings-storage-header">
                        <strong>{formatBytes(cacheStats.usedBytes)} / {formatBytes(cacheStats.totalBytes)}</strong>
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
                    <span className="settings-storage-caption">已缓存 {cacheStats.fileCount} 个文件</span>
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
