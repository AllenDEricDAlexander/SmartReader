import type {ReactNode} from 'react';
import type {DocumentSession} from '../documents/documentModels';
import './annotations/readerAnnotations.css';

export function ReaderLeftPanel({children}: {activeSession: DocumentSession; children: ReactNode}) {
    return (
        <aside id="reader-current-reading" className="reader-left-panel" aria-label="阅读侧栏">
            {children}
        </aside>
    );
}
