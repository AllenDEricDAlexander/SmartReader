import type {ReactNode} from 'react';
import type {DocumentSession} from '../documents/documentModels';
import './annotations/readerAnnotations.css';

export function ReaderLeftPanel({activeSession, children}: {activeSession: DocumentSession; children: ReactNode}) {
    const percent = Math.round(activeSession.progress * 100);
    return (
        <aside id="reader-current-reading" className="reader-left-panel" aria-label="阅读侧栏">
            <header className="reading-progress">
                <strong title={activeSession.title}>{activeSession.title}</strong>
                <span>第 {activeSession.page}{activeSession.totalPages ? ` / ${activeSession.totalPages}` : ''} 页</span>
                <div role="progressbar" aria-label="阅读进度" aria-valuenow={percent}
                     aria-valuemin={0} aria-valuemax={100} title={`${percent}%`}>
                    <span style={{width: `${percent}%`}}/>
                </div>
            </header>
            {children}
        </aside>
    );
}
