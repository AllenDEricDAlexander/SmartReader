import {AlertCircle, CheckCircle2, Loader2} from 'lucide-react';
import {CheckUpdatesButton} from '../settings/CheckUpdatesButton';
import {ViewControls} from '../viewer/ViewControls';
import {maxZoom, minZoom} from '../viewer/zoomLevels';
import type {HomeTaskStatus} from './homeTypes';

type HomeStatusBarProps = {
    scale: number;
    disabled?: boolean;
    taskStatus?: HomeTaskStatus;
    onScaleChange(scale: number): void;
    onCheckUpdates?(): void | Promise<void>;
};

const taskStatusLabels: Record<HomeTaskStatus, string> = {
    idle: '无任务运行中',
    opening: '正在打开文件',
    importing: '正在导入文献',
    caching: '正在更新缓存',
    error: '任务异常',
};

export function HomeStatusBar({
                                  scale,
                                  disabled,
                                  taskStatus = 'idle',
                                  onScaleChange,
                                  onCheckUpdates,
                              }: HomeStatusBarProps) {
    return (
        <footer className="home-status-bar" aria-label="首页状态栏">
            <div className="home-status-left">
                <span className="local-mode-dot" aria-hidden="true"/>
                <span>本地模式</span>
                <span aria-hidden="true">·</span>
                <span>所有数据保存在本地</span>
            </div>
            <div className="home-status-right">
        <span className={taskStatus === 'error' ? 'home-task-status error' : 'home-task-status'}>
          {taskStatus === 'error' ? (
              <AlertCircle size={15} aria-hidden="true"/>
          ) : taskStatus === 'idle' ? (
              <CheckCircle2 size={15} aria-hidden="true"/>
          ) : (
              <Loader2 size={15} className="sr-spin" aria-hidden="true"/>
          )}
          <span>{taskStatusLabels[taskStatus]}</span>
        </span>
                <ViewControls
                    label="首页"
                    scale={scale}
                    disabled={disabled}
                    canZoomIn={scale < maxZoom}
                    canZoomOut={scale > minZoom}
                    onZoomIn={() => onScaleChange(Math.min(maxZoom, Math.round((scale + 0.1) * 100) / 100))}
                    onZoomOut={() => onScaleChange(Math.max(minZoom, Math.round((scale - 0.1) * 100) / 100))}
                    onSelectScale={onScaleChange}
                />
                <CheckUpdatesButton placement="status-bar" onCheckUpdates={onCheckUpdates}/>
            </div>
        </footer>
    );
}

export type {HomeStatusBarProps};
