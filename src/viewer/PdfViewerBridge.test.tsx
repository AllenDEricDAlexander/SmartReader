import {act, fireEvent, render, screen} from '@testing-library/react';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {addDocumentSession, createEmptyDocumentState} from '../documents/documentSessionStore';
import {NoteDrafts} from '../reader/annotations/NoteDrafts';
import {type PdfRenderer, PdfViewerBridge} from './PdfViewerBridge';
import {ViewerController} from './viewerController';
import {emptySearchState} from './viewerTypes';

const pdfJsMock = vi.hoisted(() => {
    type Listener = (event: unknown) => void;
    const listeners = new Map<string, Set<Listener>>();

    const resetListeners = () => {
        listeners.clear();
    };

    const emit = (name: string, payload: unknown) => {
        listeners.get(name)?.forEach((fn) => fn(payload));
    };

    return {
        mode: 'ready' as 'ready' | 'error' | 'password' | 'manual',
        errorMessage: 'Mock PDF failure',
        nextDoc: null as Record<string, unknown> | null,
        passwordSubmit: vi.fn(),
        lastScaleSet: null as number | string | null,
        lastPageSet: null as number | null,
        lastFindDispatch: null as Record<string, unknown> | null,
        emit,
        resetListeners,
        on(name: string, fn: Listener) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name)!.add(fn);
        },
        off(name: string, fn: Listener) {
            listeners.get(name)?.delete(fn);
        },
    };
});

vi.mock('pdfjs-dist/web/pdf_viewer.css', () => ({}));

vi.mock('pdfjs-dist', () => ({
    GlobalWorkerOptions: {workerSrc: ''},
    PasswordResponses: {
        NEED_PASSWORD: 1,
        INCORRECT_PASSWORD: 2,
    },
    getDocument: vi.fn(() => {
        const task: {
            promise: Promise<Record<string, unknown>>;
            onProgress?: (p: { loaded: number; total?: number }) => void;
            onPassword?: (cb: (pw: string) => void, reason: number) => void;
            destroy: () => Promise<void>;
        } = {
            promise: new Promise((resolve, reject) => {
                queueMicrotask(() => {
                    if (pdfJsMock.mode === 'error') {
                        reject(new Error(pdfJsMock.errorMessage));
                        return;
                    }
                    if (pdfJsMock.mode === 'password') {
                        task.onPassword?.((pw) => pdfJsMock.passwordSubmit(pw), 1);
                        return;
                    }
                    if (pdfJsMock.mode === 'manual') {
                        return;
                    }
                    resolve(
                        pdfJsMock.nextDoc ?? {
                            numPages: 5,
                            getMetadata: async () => ({info: {}}),
                            getOutline: async () => [],
                            destroy: async () => undefined,
                        },
                    );
                });
            }),
            destroy: vi.fn().mockResolvedValue(undefined),
        };
        return task;
    }),
}));

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => {
    class MockEventBus {
        on(name: string, fn: (event: unknown) => void) {
            pdfJsMock.on(name, fn);
        }

        off(name: string, fn: (event: unknown) => void) {
            pdfJsMock.off(name, fn);
        }

        dispatch(name: string, payload: unknown) {
            if (name === 'find') {
                pdfJsMock.lastFindDispatch = payload as Record<string, unknown>;
            }
            pdfJsMock.emit(name, payload);
        }
    }

    class MockPDFLinkService {
        setViewer = vi.fn();
        setDocument = vi.fn();
    }

    class MockPDFFindController {
        pageMatches: number[][] = [];
        pageMatchesLength: number[][] = [];
        _pageContents: string[] = [];
        selected = {pageIdx: -1, matchIdx: -1};
    }

    class MockPDFViewer {
        setDocument = vi.fn(() => {
            queueMicrotask(() => pdfJsMock.emit('pagesinit', {}));
        });
        cleanup = vi.fn();
        getPageView = vi.fn(() => null);
        private _scale = 1;
        private _page = 1;

        get currentScale() {
            return this._scale;
        }

        set currentScale(value: number) {
            this._scale = value;
            pdfJsMock.lastScaleSet = value;
        }

        set currentScaleValue(value: string) {
            pdfJsMock.lastScaleSet = value;
        }

        get currentPageNumber() {
            return this._page;
        }

        set currentPageNumber(value: number) {
            this._page = value;
            pdfJsMock.lastPageSet = value;
        }
    }

    return {
        EventBus: MockEventBus,
        PDFLinkService: MockPDFLinkService,
        PDFFindController: MockPDFFindController,
        PDFViewer: MockPDFViewer,
        FindState: {
            FOUND: 0,
            NOT_FOUND: 1,
            WRAPPED: 2,
            PENDING: 3,
        },
    };
});

async function flushMicrotasks() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('PdfViewerBridge', () => {
    afterEach(() => {
        pdfJsMock.mode = 'ready';
        pdfJsMock.errorMessage = 'Mock PDF failure';
        pdfJsMock.nextDoc = null;
        pdfJsMock.lastScaleSet = null;
        pdfJsMock.lastPageSet = null;
        pdfJsMock.lastFindDispatch = null;
        pdfJsMock.passwordSubmit.mockClear();
        pdfJsMock.resetListeners();
    });

    async function renderMarkedPage(text: string | null = null) {
        const {sessions} = addDocumentSession(createEmptyDocumentState(), {
            kind: 'library', paperId: 'sample', name: 'sample.pdf',
        });
        const onDeleteAnnotation = vi.fn().mockResolvedValue(undefined);
        const onChangeMarkup = vi.fn().mockResolvedValue(undefined);
        const onOpenAnnotation = vi.fn();
        const onHighlightSelection = vi.fn();
        const area = {pageIndex: 0, top: 10, left: 10, width: 20, height: 3};
        const mark = {
            id: -7, documentKey: 'paper:sample', type: 'underline' as const, color: '#4ade80',
            page: 1, areas: [area, {...area, pageIndex: 1}], quote: '跨页划线', text,
            createdAt: '2026-07-10', updatedAt: '2026-07-10',
        };
        const view = (annotations: typeof mark[]) => (
            <NoteDrafts sessions={sessions} onChangeMarkup={onChangeMarkup} onDeleteAnnotation={onDeleteAnnotation}>
                <PdfViewerBridge source={{sessionId: 'sample', url: 'blob:sample'}} annotations={annotations}
                                 onProgressChange={vi.fn()} onOpenAnnotation={onOpenAnnotation}
                                 onHighlightSelection={onHighlightSelection}/>
            </NoteDrafts>
        );
        const {container, rerender} = render(view([mark]));
        await flushMicrotasks();
        const page = document.createElement('div');
        page.className = 'page';
        page.dataset.pageNumber = '2';
        const link = document.createElement('a');
        page.append(link);
        const viewer = container.querySelector<HTMLElement>('.pdfViewer')!;
        viewer.append(page);
        const bounds = new DOMRect(0, 0, 500, 800);
        page.getBoundingClientRect = viewer.parentElement!.getBoundingClientRect = () => bounds;
        act(() => pdfJsMock.emit('pagerendered', {pageNumber: 2, source: {div: page}}));
        const point = {clientX: 100, clientY: 103};
        return {mark, page, link, point, onChangeMarkup, onOpenAnnotation, onHighlightSelection,
            onDeleteAnnotation, removeMark: () => rerender(view([]))};
    }

    it.each([null, '', '  \n '])('deletes without confirmation when the only text is the quote (remark %j)', async text => {
        const {page, point, onDeleteAnnotation, removeMark} = await renderMarkedPage(text);
        fireEvent.mouseDown(page, point);
        fireEvent.mouseUp(page, point);
        const trash = screen.getByRole('button', {name: '删除标记'});
        onDeleteAnnotation.mockRejectedValueOnce(new Error('write failed'));
        fireEvent.click(trash);
        expect(onDeleteAnnotation).toHaveBeenCalledWith('paper:sample', -7);
        expect(trash).toBeDisabled();
        expect(screen.queryByText('确认删除')).toBeNull();
        await flushMicrotasks();
        expect(screen.getByRole('alert')).toHaveTextContent('删除失败，请重试。');
        fireEvent.click(trash);
        await flushMicrotasks();
        expect(onDeleteAnnotation).toHaveBeenCalledTimes(2);
        removeMark();
        expect(screen.queryByRole('group', {name: '编辑标记'})).toBeNull();
    });

    it('confirms deleting the full mark from a second-page fragment and keeps a failed deletion retryable', async () => {
        const {page, point, onDeleteAnnotation, onOpenAnnotation, removeMark} = await renderMarkedPage('我的备注');
        const button = (name: string) => screen.getByRole('button', {name});
        fireEvent.mouseDown(page, point);
        fireEvent.mouseUp(page, point);
        fireEvent.click(button('删除标记'));
        expect(screen.getByText('删除标记及其备注？')).toBeVisible();
        fireEvent.keyDown(document, {key: 'Escape'});
        expect(screen.queryByText('确认删除')).toBeNull();
        fireEvent.click(button('删除标记'));
        fireEvent.click(button('取消'));
        expect(onDeleteAnnotation).not.toHaveBeenCalled();

        onDeleteAnnotation.mockRejectedValueOnce(new Error('write failed'));
        fireEvent.click(button('删除标记'));
        fireEvent.click(button('确认删除'));
        await flushMicrotasks();
        expect(screen.getByRole('alert')).toHaveTextContent('删除失败，请重试。');
        fireEvent.click(button('确认删除'));
        expect(button('确认删除')).toBeDisabled();
        await flushMicrotasks();
        expect(onDeleteAnnotation.mock.calls).toEqual([['paper:sample', -7], ['paper:sample', -7]]);
        removeMark();
        expect(screen.queryByRole('group', {name: '编辑标记'})).toBeNull();
        expect(onOpenAnnotation).not.toHaveBeenCalled();
    });

    it('opens styling and remarks on the clicked fragment without creating a selection or following a drag', async () => {
        const {mark, page, point, link, onOpenAnnotation, onHighlightSelection, onChangeMarkup} = await renderMarkedPage();
        fireEvent.mouseDown(link, point);
        fireEvent.mouseUp(link, point);
        fireEvent.mouseDown(page, {...point, clientX: 70});
        fireEvent.mouseUp(page, point);
        expect(screen.queryByRole('group', {name: '编辑标记'})).toBeNull();

        fireEvent.mouseDown(page, point);
        fireEvent.mouseUp(page, point);
        expect(screen.getByRole('button', {name: '下划线'})).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', {name: '绿色'})).toHaveAttribute('aria-pressed', 'true');
        expect(onOpenAnnotation).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {name: '高亮'}));
        await flushMicrotasks();
        expect(onChangeMarkup).toHaveBeenCalledWith(mark, {type: 'highlight'});
        fireEvent.click(screen.getByRole('button', {name: '蓝色'}));
        await flushMicrotasks();
        expect(onChangeMarkup).toHaveBeenCalledWith(mark, {color: '#60a5fa'});
        fireEvent.click(screen.getByRole('button', {name: '添加备注'}));
        expect(onOpenAnnotation).toHaveBeenCalledWith(-7);
        expect(screen.queryByRole('group', {name: '编辑标记'})).toBeNull();
        expect(onHighlightSelection).not.toHaveBeenCalled();
    });

    it('publishes resolved PDF chapters with document metadata', async () => {
        pdfJsMock.nextDoc = {
            numPages: 10,
            getMetadata: async () => ({info: {Title: 'Book'}}),
            getOutline: async () => [{title: '第一章', dest: [2]}],
            destroy: async () => undefined,
        };
        const onDocumentInfo = vi.fn();
        render(
            <PdfViewerBridge
                source={{sessionId: 'outline', url: 'blob:outline'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
            />,
        );
        await flushMicrotasks();

        expect(onDocumentInfo).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: 'outline',
                title: 'Book',
                outline: [{id: '0', title: '第一章', page: 3, children: []}],
            }),
        );
    });

    it('keeps the PDF readable when its embedded outline cannot be loaded', async () => {
        pdfJsMock.nextDoc = {
            numPages: 10,
            getMetadata: async () => ({info: {}}),
            getOutline: async () => {
                throw new Error('broken outline');
            },
            destroy: async () => undefined,
        };
        const onDocumentInfo = vi.fn();
        const onLoadError = vi.fn();
        const {container} = render(
            <PdfViewerBridge
                source={{sessionId: 'outline', url: 'blob:outline'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
                onLoadError={onLoadError}
            />,
        );
        await flushMicrotasks();

        expect(onDocumentInfo).toHaveBeenCalledWith(
            expect.objectContaining({
                outline: [],
                outlineError: expect.stringContaining('目录读取失败'),
            }),
        );
        expect(onLoadError).not.toHaveBeenCalled();
        expect(container.querySelector('.pdfViewer')).toBeInTheDocument();
    });

    it('ignores a late outline after the same session is replaced with a different PDF', async () => {
        let resolveOutline!: (items: unknown[]) => void;
        const pendingOutline = new Promise<unknown[]>((done) => {
            resolveOutline = done;
        });
        pdfJsMock.nextDoc = {
            numPages: 10,
            getMetadata: async () => ({info: {}}),
            getOutline: () => pendingOutline,
            destroy: async () => undefined,
        };

        const onDocumentInfo = vi.fn();
        const view = render(
            <PdfViewerBridge
                source={{sessionId: 'same', url: 'blob:first'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
            />,
        );
        await flushMicrotasks();

        pdfJsMock.mode = 'manual';
        view.rerender(
            <PdfViewerBridge
                source={{sessionId: 'same', url: 'blob:second'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
            />,
        );

        await act(async () => {
            resolveOutline([{title: 'Old chapter', dest: [2]}]);
        });
        expect(onDocumentInfo).not.toHaveBeenCalled();
    });

    it('maps white PDF pixels to the eye-care paper color while preserving black and opacity', () => {
        const {container} = render(
            <PdfViewerBridge
                source={{sessionId: 'eye-care', url: 'blob:eye-care', restore: {page: 1, zoom: 1.1}}}
                onProgressChange={vi.fn()}
            />,
        );
        const matrix = container.querySelector('feColorMatrix')!;
        expect(matrix.closest('filter')).toHaveAttribute('color-interpolation-filters', 'sRGB');
        const values = matrix.getAttribute('values')!.trim().split(/\s+/).map(Number);
        const transform = (pixel: number[]) =>
            Array.from({length: 4}, (_, channel) => {
                const row = values.slice(channel * 5, channel * 5 + 5);
                return Math.round(
                    row.slice(0, 4).reduce((value, coefficient, index) => value + coefficient * pixel[index], row[4] * 255),
                );
            });
        expect(values).toHaveLength(20);
        expect(transform([255, 255, 255, 255])).toEqual([199, 237, 204, 255]);
        expect(transform([0, 0, 0, 255])).toEqual([0, 0, 0, 255]);
        expect(transform([255, 255, 255, 128])).toEqual([199, 237, 204, 128]);
    });

    it('keeps each PDF tint reference valid when zoom crosses 100–120% and another viewer closes', async () => {
        const onProgressChange = vi.fn();
        const first = render(
            <PdfViewerBridge source={{sessionId: 'first', url: 'blob:first'}} onProgressChange={onProgressChange}/>,
        );
        const second = render(
            <PdfViewerBridge source={{sessionId: 'second', url: 'blob:second'}} onProgressChange={onProgressChange}/>,
        );
        await flushMicrotasks();

        const firstId = first.container.querySelector('filter')!.id;
        const secondId = second.container.querySelector('filter')!.id;
        expect(firstId).not.toBe(secondId);
        first.unmount();

        for (const scale of [0.9, 1, 1.1, 1.2, 1.3, 1.5]) {
            act(() => pdfJsMock.emit('scalechanging', {scale}));
            expect(onProgressChange).toHaveBeenLastCalledWith(
                expect.objectContaining({sessionId: 'second', zoom: scale}),
            );
            expect(second.container.querySelector('.pdf-viewer-bridge')).toHaveStyle({
                '--sr-eye-care-filter': `url("#${secondId}")`,
            });
            expect(document.getElementById(secondId)).toBeInTheDocument();
        }
    });

    it('scopes the eye-care filter to the PDF canvas and removes its dependency on background blending', () => {
        const styles = readFileSync(join(process.cwd(), 'src/app/styles.css'), 'utf8');
        expect(styles).toMatch(/:root\[data-theme="eye-care"\]\s*{[^}]*--sr-page-bg:\s*#C7EDCC;[^}]*--sr-pdf-blend:\s*normal;/s);
        expect(styles).toMatch(
            /:root\[data-theme="eye-care"\] \.pdf-viewer-bridge \.pdfViewer \.canvasWrapper > canvas,\s*:root\[data-theme="eye-care"\] \.pdf-viewer-bridge \.pdf-page-preview\s*{\s*filter:\s*var\(--sr-eye-care-filter, none\);\s*}/,
        );
        expect(styles).toMatch(/\.pdf-viewer-container\s*{[^}]*position:\s*absolute;/s);
    });

    it('ignores renderer callbacks from a replaced URL even when the session id is reused', () => {
        let old!: Parameters<PdfRenderer>[0];
        const renderer: PdfRenderer = (props) => {
            if (props.fileUrl === 'blob:private') old = props;
            return <div>{props.fileUrl}</div>;
        };
        const onProgressChange = vi.fn();
        const onLoadError = vi.fn();
        const onSearchStateChange = vi.fn();
        const onHighlightSelection = vi.fn();
        const callbacks = {onProgressChange, onLoadError, onSearchStateChange, onHighlightSelection};
        const {rerender} = render(
            <PdfViewerBridge source={{sessionId: 'same', url: 'blob:private'}} renderer={renderer} {...callbacks} />,
        );
        rerender(
            <PdfViewerBridge source={{sessionId: 'same', url: 'blob:reopened'}} renderer={renderer} {...callbacks} />,
        );
        act(() => {
            old.onPageChange(9, 10);
            old.onSearchStateChange?.({...emptySearchState, keyword: 'private excerpt'});
            old.onLoadError?.({status: 'error', message: 'old failure'});
            old.onHighlightSelection?.({
                page: 1,
                selectedText: 'private excerpt',
                areas: [],
                kind: 'note',
                color: '#fff'
            });
        });
        expect(onProgressChange).not.toHaveBeenCalled();
        expect(onLoadError).not.toHaveBeenCalled();
        expect(onSearchStateChange).not.toHaveBeenCalled();
        expect(onHighlightSelection).not.toHaveBeenCalled();
        expect(screen.getByText('blob:reopened')).toBeInTheDocument();
    });

    it('does not publish late metadata from a previous document', async () => {
        let finish!: (value: { info: { Title: string } }) => void;
        const metadata = new Promise<{ info: { Title: string } }>((resolve) => {
            finish = resolve;
        });
        pdfJsMock.nextDoc = {
            numPages: 2,
            getMetadata: () => metadata,
            getOutline: async () => [],
            destroy: async () => undefined,
        };

        const onDocumentInfo = vi.fn();
        const props = {onProgressChange: vi.fn(), onDocumentInfo};
        const {rerender} = render(<PdfViewerBridge source={{sessionId: 'a', url: 'blob:a'}} {...props} />);
        await flushMicrotasks();

        pdfJsMock.mode = 'manual';
        rerender(<PdfViewerBridge source={{sessionId: 'b', url: 'blob:b'}} {...props} />);
        await act(async () => {
            finish({info: {Title: 'Private title'}});
            await metadata;
        });
        expect(onDocumentInfo).not.toHaveBeenCalled();
    });

    it('shows an empty message without a source', () => {
        render(<PdfViewerBridge source={null} onProgressChange={vi.fn()}/>);
        expect(screen.getByText('No PDF selected')).toBeInTheDocument();
    });

    it('passes source and callbacks to the renderer', () => {
        const renderer: PdfRenderer = ({
                                           annotations,
                                           fileUrl,
                                           onHighlightSelection,
                                           onPageChange,
                                           onZoomChange,
                                       }) => (
            <button
                type="button"
                onClick={() => {
                    onPageChange(4, 10);
                    onZoomChange(1.25);
                    onHighlightSelection?.({
                        selectedText: annotations[0]?.quote ?? '',
                        page: 4,
                        areas: [{pageIndex: 3, top: 1, left: 2, height: 3, width: 4}],
                        kind: 'highlight',
                        color: '#facc15',
                    });
                }}
            >
                Render {fileUrl}
            </button>
        );
        const onProgressChange = vi.fn();
        const onHighlightSelection = vi.fn();

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                annotations={[
                    {
                        id: 1,
                        documentKey: 'desktop:/tmp/book.pdf',
                        page: 4,
                        type: 'highlight',
                        color: '#facc15',
                        text: null,
                        quote: 'Selected text',
                        areas: [{pageIndex: 3, top: 1, left: 2, height: 3, width: 4}],
                        createdAt: '2026-06-16T00:00:00Z',
                        updatedAt: '2026-06-16T00:00:00Z',
                    },
                ]}
                renderer={renderer}
                onHighlightSelection={onHighlightSelection}
                onProgressChange={onProgressChange}
            />,
        );

        screen.getByText('Render blob:book').click();

        expect(onProgressChange).toHaveBeenCalledWith({
            sessionId: 'session-a',
            page: 4,
            totalPages: 10,
            zoom: 1.25,
        });
        expect(onHighlightSelection).toHaveBeenCalledWith({
            selectedText: 'Selected text',
            page: 4,
            areas: [{pageIndex: 3, top: 1, left: 2, height: 3, width: 4}],
            kind: 'highlight',
            color: '#facc15',
        });
    });

    it('shows a recoverable timeout instead of spinning forever', async () => {
        vi.useFakeTimers();
        const renderer: PdfRenderer = () => <div>Loading forever</div>;
        const onLoadError = vi.fn();

        try {
            render(
                <PdfViewerBridge
                    source={{sessionId: 'session-a', url: 'blob:book'}}
                    renderer={renderer}
                    loadingTimeoutMs={1000}
                    onLoadError={onLoadError}
                    onProgressChange={vi.fn()}
                />,
            );

            await act(async () => {
                vi.advanceTimersByTime(1000);
            });

            expect(screen.getByRole('alert')).toHaveTextContent('PDF loading timed out');
            expect(onLoadError).toHaveBeenCalledWith({
                status: 'timeout',
                message: 'PDF loading timed out',
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not replace a real PDF load error with a later timeout', async () => {
        vi.useFakeTimers();
        pdfJsMock.mode = 'error';
        pdfJsMock.errorMessage = 'Invalid PDF bytes';
        const onLoadError = vi.fn();

        try {
            render(
                <PdfViewerBridge
                    source={{sessionId: 'session-a', url: 'blob:book'}}
                    loadingTimeoutMs={1000}
                    onLoadError={onLoadError}
                    onProgressChange={vi.fn()}
                />,
            );

            await flushMicrotasks();

            expect(screen.getByRole('alert')).toHaveTextContent('PDF failed to load');
            expect(screen.getByRole('alert')).toHaveTextContent('Invalid PDF bytes');
            expect(onLoadError).toHaveBeenCalledWith({
                status: 'error',
                message: 'Invalid PDF bytes',
            });

            await act(async () => {
                vi.advanceTimersByTime(1500);
            });

            expect(screen.getByRole('alert')).not.toHaveTextContent('PDF loading timed out');
            expect(onLoadError).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('binds and clears a provided viewer controller', () => {
        const renderer: PdfRenderer = () => <div>Rendered PDF</div>;
        const controller = new ViewerController();
        const {unmount} = render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                renderer={renderer}
                controller={controller}
                onProgressChange={vi.fn()}
            />,
        );

        expect(controller.fitPage()).toBe(true);
        unmount();
        expect(controller.fitPage()).toBe(false);
    });

    it('prompts for a password instead of waiting for the load watchdog', async () => {
        vi.useFakeTimers();
        pdfJsMock.mode = 'password';
        const onLoadError = vi.fn();

        try {
            render(
                <PdfViewerBridge
                    source={{sessionId: 'session-a', url: 'blob:locked'}}
                    loadingTimeoutMs={1000}
                    onLoadError={onLoadError}
                    onProgressChange={vi.fn()}
                />,
            );

            await flushMicrotasks();

            await act(async () => {
                vi.advanceTimersByTime(5000);
            });

            expect(onLoadError).not.toHaveBeenCalled();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(screen.getByLabelText('文档密码')).toBeInTheDocument();
        } finally {
            vi.useRealTimers();
        }
    });

    it('forwards a typed password to the viewer', async () => {
        pdfJsMock.mode = 'password';

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:locked'}}
                onProgressChange={vi.fn()}
            />,
        );

        await flushMicrotasks();

        fireEvent.change(screen.getByLabelText('PDF 密码'), {target: {value: 'hunter2'}});
        fireEvent.click(screen.getByRole('button', {name: '解锁文档'}));

        expect(pdfJsMock.passwordSubmit).toHaveBeenCalledWith('hunter2');
    });

    it('reports embedded document metadata after load', async () => {
        pdfJsMock.nextDoc = {
            numPages: 86,
            getMetadata: async () => ({
                info: {PDFFormatVersion: '1.7', Author: '张明', Keywords: 'AI, ML'},
            }),
            getOutline: async () => [],
            destroy: async () => undefined,
        };
        const onDocumentInfo = vi.fn();

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
            />,
        );
        await flushMicrotasks();

        expect(onDocumentInfo).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: 'session-a',
                pageCount: 86,
                pdfVersion: '1.7',
                author: '张明',
                keywords: 'AI, ML',
                subject: null,
            }),
        );
    });

    it('still opens a document whose metadata cannot be read', async () => {
        pdfJsMock.nextDoc = {
            numPages: 3,
            getMetadata: () => Promise.reject(new Error('no metadata')),
            getOutline: async () => [],
            destroy: async () => undefined,
        };
        const onDocumentInfo = vi.fn();

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                onProgressChange={vi.fn()}
                onDocumentInfo={onDocumentInfo}
            />,
        );
        await flushMicrotasks();

        expect(onDocumentInfo).toHaveBeenCalledWith(
            expect.objectContaining({pageCount: 3, pdfVersion: null, author: null}),
        );
    });

    it('passes case and whole-word options through to the search controller', async () => {
        const controller = new ViewerController();

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                controller={controller}
                onProgressChange={vi.fn()}
            />,
        );
        await flushMicrotasks();

        act(() => {
            controller.search('method', {matchCase: true, wholeWords: true});
        });

        expect(pdfJsMock.lastFindDispatch).toMatchObject({
            query: 'method',
            caseSensitive: true,
            entireWord: true,
            highlightAll: true,
        });
    });

    it('opens the real viewer at the restored page and zoom', async () => {
        pdfJsMock.nextDoc = {
            numPages: 50,
            getMetadata: async () => ({info: {}}),
            getOutline: async () => [],
            destroy: async () => undefined,
        };

        render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book', restore: {page: 42, zoom: 1.5}}}
                onProgressChange={vi.fn()}
            />,
        );
        await flushMicrotasks();

        expect(pdfJsMock.lastPageSet).toBe(42);
        expect(pdfJsMock.lastScaleSet).toBe(1.5);
    });

    it('reports restored zoom on the first document load and increments from that scale before any zoom event', async () => {
        pdfJsMock.nextDoc = {
            numPages: 6,
            getMetadata: async () => ({info: {}}),
            getOutline: async () => [],
            destroy: async () => undefined,
        };
        const controller = new ViewerController();
        const onProgressChange = vi.fn();
        render(
            <PdfViewerBridge
                source={{sessionId: 'restored', url: 'blob:restored', restore: {page: 2, zoom: 1.1}}}
                controller={controller}
                onProgressChange={onProgressChange}
            />,
        );
        await flushMicrotasks();

        expect(onProgressChange).toHaveBeenLastCalledWith({
            sessionId: 'restored',
            page: 2,
            totalPages: 6,
            zoom: 1.1,
        });

        act(() => {
            controller.zoomIn();
        });
        expect(pdfJsMock.lastScaleSet).toBeCloseTo(1.2);

        act(() => {
            pdfJsMock.emit('scalechanging', {scale: 1.2});
            controller.zoomOut();
        });
        expect(pdfJsMock.lastScaleSet).toBeCloseTo(1.1);

        act(() => {
            controller.zoomTo(0.25);
        });
        expect(pdfJsMock.lastScaleSet).toBe(0.25);

        act(() => {
            controller.zoomTo(3);
        });
        expect(pdfJsMock.lastScaleSet).toBe(3);
    });

    it('initializes zoom from the replacement source rather than the previous document scale', async () => {
        pdfJsMock.nextDoc = {
            numPages: 6,
            getMetadata: async () => ({info: {}}),
            getOutline: async () => [],
            destroy: async () => undefined,
        };
        const controller = new ViewerController();
        const onProgressChange = vi.fn();
        const view = render(
            <PdfViewerBridge
                source={{sessionId: 'same', url: 'blob:first', restore: {page: 2, zoom: 1.5}}}
                controller={controller}
                onProgressChange={onProgressChange}
            />,
        );
        await flushMicrotasks();

        act(() => {
            pdfJsMock.emit('scalechanging', {scale: 2});
        });

        view.rerender(
            <PdfViewerBridge
                source={{sessionId: 'same', url: 'blob:second', restore: {page: 3, zoom: 0.8}}}
                controller={controller}
                onProgressChange={onProgressChange}
            />,
        );
        await flushMicrotasks();

        expect(onProgressChange).toHaveBeenLastCalledWith({
            sessionId: 'same',
            page: 3,
            totalPages: 6,
            zoom: 0.8,
        });
        act(() => {
            controller.zoomOut();
        });
        expect(pdfJsMock.lastScaleSet).toBeCloseTo(0.7);
    });

    it('keeps progress callbacks stable when the parent passes new handlers', () => {
        const seenPageHandlers: unknown[] = [];
        const seenZoomHandlers: unknown[] = [];
        const renderer: PdfRenderer = ({onPageChange, onZoomChange}) => {
            seenPageHandlers.push(onPageChange);
            seenZoomHandlers.push(onZoomChange);
            return <div>Rendered PDF</div>;
        };

        const {rerender} = render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                renderer={renderer}
                onProgressChange={vi.fn()}
            />,
        );

        rerender(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                renderer={renderer}
                onProgressChange={vi.fn()}
            />,
        );

        expect(seenPageHandlers.length).toBeGreaterThan(1);
        expect(new Set(seenPageHandlers).size).toBe(1);
        expect(new Set(seenZoomHandlers).size).toBe(1);
    });

    it('reports progress through the newest parent handler', () => {
        const renderer: PdfRenderer = ({onPageChange}) => (
            <button type="button" onClick={() => onPageChange(3, 12)}>
                Report page
            </button>
        );
        const stale = vi.fn();
        const fresh = vi.fn();

        const {rerender} = render(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                renderer={renderer}
                onProgressChange={stale}
            />,
        );
        rerender(
            <PdfViewerBridge
                source={{sessionId: 'session-a', url: 'blob:book'}}
                renderer={renderer}
                onProgressChange={fresh}
            />,
        );

        act(() => {
            screen.getByRole('button', {name: 'Report page'}).click();
        });

        expect(stale).not.toHaveBeenCalled();
        expect(fresh).toHaveBeenCalledWith(
            expect.objectContaining({sessionId: 'session-a', page: 3, totalPages: 12}),
        );
    });
});
