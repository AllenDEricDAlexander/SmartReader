import type {RenderedBook} from '../renderTypes';
import {createBookPdfSource} from './typstBook';

/** Compile an offline book. The disposable Worker also gives cancellation real teeth. */
export async function createBookPdf(book: RenderedBook, signal?: AbortSignal): Promise<Uint8Array> {
    signal?.throwIfAborted();
    const input = createBookPdfSource(book);
    signal?.throwIfAborted();
    return new Promise<Uint8Array>((resolve, reject) => {
        const worker = new Worker(new URL('./bookPdf.worker.ts', import.meta.url), {type: 'module'});
        const cleanup = () => {
            worker.terminate();
            signal?.removeEventListener('abort', abort);
        };
        const abort = () => {
            cleanup();
            reject(signal?.reason ?? new DOMException('已取消 PDF 导出。', 'AbortError'));
        };
        signal?.addEventListener('abort', abort, {once: true});
        worker.onmessage = (event: MessageEvent<{bytes?: Uint8Array; error?: string}>) => {
            cleanup();
            if (event.data.bytes) resolve(event.data.bytes);
            else reject(new Error(event.data.error || 'PDF 导出失败。'));
        };
        worker.onerror = (event) => {
            cleanup();
            reject(new Error(event.message || '无法启动 PDF 离线排版引擎。'));
        };
        worker.postMessage(input, input.assets.map((asset) => asset.bytes.buffer));
    });
}
