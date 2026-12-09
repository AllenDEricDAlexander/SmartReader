import {type EventBus, FindState, type PDFFindController, type PDFViewer} from 'pdfjs-dist/web/pdf_viewer.mjs';
import {
    defaultSearchOptions,
    emptySearchState,
    type ViewerSearchMatch,
    type ViewerSearchOptions,
    type ViewerSearchState,
} from './viewerTypes';

const EXCERPT_PADDING = 40;

export type MatchCoordinate = {
    pageIndex: number;
    matchIndex: number;
};

type FindControllerLike = Pick<PDFFindController, 'pageMatches' | 'pageMatchesLength' | 'selected'> & {
    _pageContents?: string[];
};

export function buildSearchMatches(
    pageMatches: readonly (readonly number[])[] | undefined,
    pageMatchesLength: readonly (readonly number[])[] | undefined,
    pageContents: readonly string[] | undefined,
): { matches: ViewerSearchMatch[]; coordinates: MatchCoordinate[] } {
    const matches: ViewerSearchMatch[] = [];
    const coordinates: MatchCoordinate[] = [];
    if (!pageMatches) {
        return {matches, coordinates};
    }

    for (let pageIndex = 0; pageIndex < pageMatches.length; pageIndex += 1) {
        const offsets = pageMatches[pageIndex];
        if (!offsets || offsets.length === 0) {
            continue;
        }
        const lengths = pageMatchesLength?.[pageIndex] ?? [];
        const pageText = pageContents?.[pageIndex] ?? '';

        for (let matchIdx = 0; matchIdx < offsets.length; matchIdx += 1) {
            const startIndex = offsets[matchIdx];
            const matchLength = lengths[matchIdx] ?? 0;
            const endIndex = startIndex + matchLength;
            const excerptStart = Math.max(0, startIndex - EXCERPT_PADDING);
            const excerptEnd = Math.min(pageText.length, endIndex + EXCERPT_PADDING);
            const excerpt = pageText
                ? pageText.slice(excerptStart, excerptEnd).replace(/\s+/g, ' ').trim()
                : '';

            matches.push({
                index: matches.length + 1,
                page: pageIndex + 1,
                excerpt: pageText
                    ? `${excerptStart > 0 ? '…' : ''}${excerpt}${excerptEnd < pageText.length ? '…' : ''}`
                    : `第 ${pageIndex + 1} 页匹配`,
            });
            coordinates.push({pageIndex, matchIndex: matchIdx});
        }
    }

    return {matches, coordinates};
}

export class PdfSearchAdapter {
    private disposed = false;
    private generation = 0;
    private currentKeyword = '';
    private currentOptions: ViewerSearchOptions = defaultSearchOptions;
    private coordinates: MatchCoordinate[] = [];
    private state: ViewerSearchState = emptySearchState;

    constructor(
        private readonly eventBus: EventBus,
        private readonly findController: FindControllerLike,
        private readonly pdfViewer: Pick<PDFViewer, 'currentPageNumber'>,
        private readonly onStateChange: (state: ViewerSearchState) => void,
    ) {
        this.eventBus.on('updatefindcontrolstate', this.handleFindState);
        this.eventBus.on('updatefindmatchescount', this.handleMatchesCount);
    }

    search(keyword: string, options: ViewerSearchOptions = defaultSearchOptions): void {
        if (this.disposed) {
            return;
        }
        this.generation += 1;
        const trimmed = keyword.trim();
        this.currentKeyword = trimmed;
        this.currentOptions = options;

        if (!trimmed) {
            this.clear();
            return;
        }

        this.eventBus.dispatch('find', {
            source: this,
            type: '',
            query: trimmed,
            caseSensitive: options.matchCase,
            entireWord: options.wholeWords,
            highlightAll: true,
            findPrevious: false,
        });
    }

    searchNext(): void {
        if (this.disposed || !this.currentKeyword) {
            return;
        }
        this.eventBus.dispatch('find', {
            source: this,
            type: 'again',
            query: this.currentKeyword,
            caseSensitive: this.currentOptions.matchCase,
            entireWord: this.currentOptions.wholeWords,
            highlightAll: true,
            findPrevious: false,
        });
    }

    searchPrevious(): void {
        if (this.disposed || !this.currentKeyword) {
            return;
        }
        this.eventBus.dispatch('find', {
            source: this,
            type: 'again',
            query: this.currentKeyword,
            caseSensitive: this.currentOptions.matchCase,
            entireWord: this.currentOptions.wholeWords,
            highlightAll: true,
            findPrevious: true,
        });
    }

    jumpToMatch(index: number): void {
        if (this.disposed || this.state.matches.length === 0) {
            return;
        }
        const total = this.state.matches.length;
        const wrapped = ((index - 1 + total) % total) + 1;
        const coord = this.coordinates[wrapped - 1];
        if (coord) {
            this.pdfViewer.currentPageNumber = coord.pageIndex + 1;
            const selected = this.findController.selected;
            if (selected) {
                selected.pageIdx = coord.pageIndex;
                selected.matchIdx = coord.matchIndex;
            }
            this.eventBus.dispatch('updatetextlayermatches', {pageIndex: coord.pageIndex});
        }
        this.publish({...this.state, currentIndex: wrapped});
    }

    clear(): void {
        this.currentKeyword = '';
        this.coordinates = [];
        this.eventBus.dispatch('find', {
            source: this,
            type: '',
            query: '',
            caseSensitive: false,
            entireWord: false,
            highlightAll: false,
            findPrevious: false,
        });
        this.publish(emptySearchState);
    }

    dispose(): void {
        this.disposed = true;
        this.eventBus.off('updatefindcontrolstate', this.handleFindState);
        this.eventBus.off('updatefindmatchescount', this.handleMatchesCount);
    }

    private readonly handleFindState = (event: {
        state?: number;
        matchesCount?: { current?: number; total?: number };
    }) => {
        if (this.disposed || !this.currentKeyword) {
            return;
        }
        if (event.state === FindState.PENDING) {
            return;
        }
        this.syncFromController(event.matchesCount?.current);
    };

    private readonly handleMatchesCount = (event: {
        matchesCount?: { current?: number; total?: number };
    }) => {
        if (this.disposed || !this.currentKeyword) {
            return;
        }
        this.syncFromController(event.matchesCount?.current);
    };

    private syncFromController(reportedCurrent?: number): void {
        const activeGeneration = this.generation;
        if (this.disposed || activeGeneration !== this.generation) {
            return;
        }

        const {matches, coordinates} = buildSearchMatches(
            this.findController.pageMatches,
            this.findController.pageMatchesLength,
            this.findController._pageContents,
        );
        this.coordinates = coordinates;

        let currentIndex = reportedCurrent ?? 0;
        if (currentIndex <= 0 && matches.length > 0) {
            const sel = this.findController.selected;
            if (sel && sel.pageIdx >= 0 && sel.matchIdx >= 0) {
                const foundPos = coordinates.findIndex(
                    (c) => c.pageIndex === sel.pageIdx && c.matchIndex === sel.matchIdx,
                );
                currentIndex = foundPos >= 0 ? foundPos + 1 : 1;
            } else {
                currentIndex = 1;
            }
        }

        this.publish({
            keyword: this.currentKeyword,
            matches,
            currentIndex: matches.length > 0 ? Math.min(matches.length, Math.max(1, currentIndex)) : 0,
            options: this.currentOptions,
        });
    }

    private publish(nextState: ViewerSearchState): void {
        if (this.disposed) {
            return;
        }
        this.state = nextState;
        this.onStateChange(nextState);
    }
}
