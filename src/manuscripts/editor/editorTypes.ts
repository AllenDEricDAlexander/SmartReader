export type EditorMode = 'rich' | 'source';
export type FormatAction = 'bold' | 'italic' | 'strike' | 'inlineCode' | 'codeBlock' | 'quote' |
    'bullet' | 'ordered' | 'task' | 'table' | 'link' | 'removeLink' | 'undo' | 'redo' | 'heading' |
    'tableRow' | 'tableColumn' | 'deleteTable';

export interface EditorFormat {
    active: FormatAction[];
    heading: number;
    link?: string;
    inTable?: boolean;
}

export const emptyFormat: EditorFormat = {active: [], heading: 0};

export interface BookEditorHandle {
    getMarkdown(): string;
    focus(): void;
    scrollToHeading(index: number): void;
    awaitPendingImages(): Promise<void>;
}

export interface BookEditorProps {
    mode: EditorMode;
    initialMarkdown: string;
    onChange: (markdown: string) => void;
    onError: (message: string) => void;
    onImage: (file: File) => Promise<string>;
    resolveImage: (url: string) => Promise<string>;
    toolbar: HTMLElement | null;
    readOnly?: boolean;
}

export interface SavedImage {
    url: string;
    name: string;
}

export interface EditorAdapter extends BookEditorHandle {
    format(action: FormatAction, value?: number | string): void;
    /** Captures the insertion point, mapping it through later local edits. */
    insertImages(images: Promise<SavedImage[]>): void;
}

export interface EngineProps {
    initialMarkdown: string;
    readOnly: boolean;
    onChange: (markdown: string) => void;
    onError: (message: string) => void;
    resolveImage: (url: string) => Promise<string>;
    saveImages: (files: File[]) => Promise<SavedImage[]>;
    onReady: (adapter: EditorAdapter) => void;
    onDispose: (adapter: EditorAdapter) => void;
    onFormat: (format: EditorFormat) => void;
    onInitializationError: (error: unknown) => void;
}
