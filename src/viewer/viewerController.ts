import type {ViewerSearchOptions} from './viewerTypes';

export type ViewerActions = {
    jumpToPage(page: number): void;
    openSearch(): void;
    search(keyword: string, options?: ViewerSearchOptions): void;
    searchNext(): void;
    searchPrevious(): void;
    jumpToMatch(index: number): void;
    zoomIn(): void;
    zoomOut(): void;
    zoomTo(scale: number): void;
    fitWidth(): void;
    fitPage(): void;
};

type BoundViewerActions = ViewerActions & {
    readPageText?(sessionId: string, page: number): Promise<string>;
};

export class ViewerController {
    private actions: BoundViewerActions | null = null;

    bind(actions: BoundViewerActions): void {
        this.actions = actions;
    }

    clear(): void {
        this.actions = null;
    }

    async readPageText(sessionId: string, page: number): Promise<string> {
        if (!this.actions?.readPageText) throw new Error('PDF 阅读器尚未准备好读取正文。');
        return this.actions.readPageText(sessionId, page);
    }

    jumpToPage(page: number): boolean {
        return this.run((actions) => actions.jumpToPage(page));
    }

    openSearch(): boolean {
        return this.run((actions) => actions.openSearch());
    }

    search(keyword: string, options?: ViewerSearchOptions): boolean {
        return this.run((actions) => actions.search(keyword, options));
    }

    searchNext(): boolean {
        return this.run((actions) => actions.searchNext());
    }

    searchPrevious(): boolean {
        return this.run((actions) => actions.searchPrevious());
    }

    jumpToMatch(index: number): boolean {
        return this.run((actions) => actions.jumpToMatch(index));
    }

    zoomIn(): boolean {
        return this.run((actions) => actions.zoomIn());
    }

    zoomOut(): boolean {
        return this.run((actions) => actions.zoomOut());
    }

    zoomTo(scale: number): boolean {
        return this.run((actions) => actions.zoomTo(scale));
    }

    fitWidth(): boolean {
        return this.run((actions) => actions.fitWidth());
    }

    fitPage(): boolean {
        return this.run((actions) => actions.fitPage());
    }

    private run(command: (actions: ViewerActions) => void): boolean {
        if (!this.actions) {
            return false;
        }

        command(this.actions);
        return true;
    }
}
