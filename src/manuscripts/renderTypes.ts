/** Paths are normalized relative to the chosen project directory, not the OS root. */
export type BookPageSource = {
    path: string;
    title: string;
    depth: number;
    group?: string;
    markdown: string;
};

export type RenderedPage = Omit<BookPageSource, 'markdown'> & {
    id: string;
    html: string;
    headings: {id: string; text: string; depth: number}[];
};

export type RenderedBook = {
    title: string;
    pages: RenderedPage[];
    warnings: string[];
};

export type ReadBookAsset = (path: string) => Promise<string>;
