import {act, fireEvent, render, screen} from '@testing-library/react';
import {StrictMode} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {createDeferredPdfViewer} from './DeferredPdfViewer';
import type {PdfViewerBridgeProps} from './PdfViewerSession';

const first = {sessionId: 'a', url: 'blob:first'};
const second = {sessionId: 'b', url: 'blob:second'};
const module = {
    PdfViewerBridge: ({source}: PdfViewerBridgeProps) => <div>{source?.sessionId}</div>,
};

function loadingViewer() {
    let resolve!: (value: typeof module) => void;
    const pending = new Promise<typeof module>((done) => { resolve = done; });
    const load = vi.fn(() => pending);
    return {Viewer: createDeferredPdfViewer(load), load, resolve: () => resolve(module)};
}

describe('on-demand PDF engine', () => {
    it('does not import PDF.js when empty or using an injected renderer', () => {
        const {Viewer, load} = loadingViewer();
        const progress = vi.fn();
        const {rerender} = render(<Viewer source={null} onProgressChange={progress}/>);
        expect(screen.getByText('No PDF selected')).toBeInTheDocument();
        rerender(<Viewer source={first} onProgressChange={progress} renderer={({fileUrl, onPageChange}) =>
            <button onClick={() => onPageChange(3, 6)}>{fileUrl}</button>}/>);
        fireEvent.click(screen.getByRole('button', {name: first.url}));
        expect(progress).toHaveBeenCalledWith({sessionId: 'a', page: 3, totalPages: 6, zoom: 1});
        expect(load).not.toHaveBeenCalled();
    });

    it('shares module loading across comparison panes, not their sources or pending callbacks', async () => {
        const {Viewer, load, resolve} = loadingViewer();
        const panes = render(<StrictMode>
            <Viewer source={first} onProgressChange={vi.fn()}/>
            <Viewer source={second} onProgressChange={vi.fn()}/>
        </StrictMode>);
        expect(screen.getAllByRole('status')).toHaveLength(2);
        expect(load).toHaveBeenCalledOnce();
        await act(async () => resolve());
        expect(screen.getByText('a')).toBeInTheDocument();
        expect(screen.getByText('b')).toBeInTheDocument();
        panes.unmount();
        render(<Viewer source={second} onProgressChange={vi.fn()}/>);
        expect(screen.getByText('b')).toBeInTheDocument();
        expect(load).toHaveBeenCalledOnce();
    });

    it('discards a closed or superseded source while the desktop renderer is loading', async () => {
        const {Viewer, resolve} = loadingViewer();
        const onProgressChange = vi.fn();
        const firstPane = render(<Viewer source={first} onProgressChange={onProgressChange}/>);
        const secondPane = render(<Viewer source={first} onProgressChange={onProgressChange}/>);
        firstPane.unmount();
        secondPane.rerender(<Viewer source={second} onProgressChange={onProgressChange}/>);
        await act(async () => resolve());
        expect(screen.queryByText('a')).toBeNull();
        expect(screen.getAllByText('b')).toHaveLength(1);
        expect(onProgressChange).not.toHaveBeenCalled();
    });

    it('keeps failed imports local and retryable without exposing raw failures', async () => {
        const load = vi.fn<() => Promise<typeof module>>()
            .mockRejectedValueOnce(new Error('internal path')).mockResolvedValue(module);
        const Viewer = createDeferredPdfViewer(load);
        render(<Viewer source={first} onProgressChange={vi.fn()}/>);
        expect(await screen.findByRole('alert')).toHaveTextContent('无法载入 PDF 阅读器');
        expect(screen.queryByText(/internal path/)).toBeNull();
        fireEvent.click(screen.getByRole('button', {name: '重试'}));
        expect(await screen.findByText('a')).toBeInTheDocument();
        expect(load).toHaveBeenCalledTimes(2);
    });
});
