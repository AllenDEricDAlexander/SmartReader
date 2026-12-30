import {ArrowRight, BookOpen, Loader2} from 'lucide-react';
import {useState} from 'react';
import type {Paper} from '../library/libraryModels';
import type {PersistedDocument} from '../persistence/persistenceApi';
import {formatProgressPercent, getDirectoryPath} from './homeDisplayUtils';

// Recent records also include new imports and paths that can no longer be reopened.
// Only the current, unlocked library view may provide a managed document.
export function findResumeDocument(documents: readonly PersistedDocument[], papersByKey: ReadonlyMap<string, Paper>) {
    let latest: PersistedDocument | undefined;
    let latestTime = -Infinity;
    for (const document of documents) {
        if (document.missing || !document.lastOpenedAt || document.progress >= 1 ||
            !Number.isInteger(document.lastPage) || document.lastPage < 1 ||
            (document.pageCount && document.lastPage >= document.pageCount)) continue;
        if (document.documentKey.startsWith('paper:')) {
            const paper = papersByKey.get(document.documentKey);
            if (!paper || paper.recentHidden) continue;
        } else if (!document.path) continue;
        const time = Date.parse(document.lastOpenedAt);
        if (time > latestTime) {
            latest = document;
            latestTime = time;
        }
    }
    return latest;
}

type HomeResumeProps = {
    document: PersistedDocument;
    paper?: Paper;
    onOpen(document: PersistedDocument): void | Promise<void>;
};

export function HomeResume({document, paper, onOpen}: HomeResumeProps) {
    const [opening, setOpening] = useState(false);
    const title = paper?.metadata.title.trim() || document.displayName;
    const citation = paper && [paper.metadata.authors.slice(0, 2).join('、'), paper.metadata.journal, paper.metadata.year]
        .filter(Boolean).join(' · ');
    const detail = citation || getDirectoryPath(document.path, document.documentKey);
    const page = document.pageCount ? `第 ${document.lastPage} / ${document.pageCount} 页` : `第 ${document.lastPage} 页`;
    const percent = document.pageCount ? formatProgressPercent(document.lastPage / document.pageCount) : null;

    const resume = async () => {
        setOpening(true);
        try {
            await onOpen(document);
        } finally {
            setOpening(false);
        }
    };

    return (
        <button type="button" className="home-resume" disabled={opening} aria-busy={opening}
                onClick={() => void resume()} aria-label={`继续阅读 ${title}，${page}`}>
            <span className="home-resume-label">
                {opening ? <Loader2 className="sr-spin" size={15} aria-hidden="true"/> : <BookOpen size={15} aria-hidden="true"/>}
                {opening ? '正在打开…' : '继续阅读'}
                <ArrowRight size={16} aria-hidden="true"/>
            </span>
            <strong title={title}>{title}</strong>
            <span className="home-resume-detail" title={detail}>{detail}</span>
            <span className="home-resume-position">
                {page}
                {percent !== null && <>
                    <span className="recent-progress" aria-hidden="true"><span style={{width: `${percent}%`}}/></span>
                    {percent}%
                </>}
            </span>
        </button>
    );
}
