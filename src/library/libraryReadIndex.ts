import type {Paper} from './libraryModels';

/** References only the papers in the currently published, accessible view. */
export class LibraryReadIndex {
    private papers = new Map<string, Paper>();

    replace(papers: readonly Paper[]): void {
        this.papers = new Map(papers.map((paper) => [paper.id, paper]));
    }

    get(id: string): Paper | undefined {
        return this.papers.get(id);
    }
}
