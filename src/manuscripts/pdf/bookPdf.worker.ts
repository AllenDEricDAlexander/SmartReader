/// <reference lib="webworker" />
import wasmUrl from '@myriaddreamin/typst-ts-web-compiler/wasm?url';
import fontUrl from '../../library/assets/NotoSansSC-Regular.ttf?url';
import monoUrl from './assets/JetBrainsMono.ttf?url';
import mathUrl from './assets/NewCMMath-Book.otf?url';
import {compileBookPdf} from './compileBookPdf';
import type {BookPdfSource} from './typstBook';

async function localAsset(url: string): Promise<ArrayBuffer> {
    const response = await fetch(url);
    if (!response.ok) throw new Error('无法加载 PDF 离线排版资源。');
    return response.arrayBuffer();
}

self.onmessage = async (event: MessageEvent<BookPdfSource>) => {
    try {
        const [wasm, font, mono, math] = await Promise.all([localAsset(wasmUrl), localAsset(fontUrl), localAsset(monoUrl), localAsset(mathUrl)]);
        const bytes = await compileBookPdf(event.data, wasm, [new Uint8Array(font), new Uint8Array(mono), new Uint8Array(math)]);
        self.postMessage({bytes}, {transfer: [bytes.buffer]});
    } catch (error) {
        self.postMessage({error: error instanceof Error ? error.message : 'PDF 导出失败。'});
    }
};
