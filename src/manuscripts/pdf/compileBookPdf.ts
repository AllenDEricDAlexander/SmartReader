import init, {TypstCompilerBuilder} from '@myriaddreamin/typst-ts-web-compiler';
import type {BookPdfSource} from './typstBook';

type CompileDiagnostic = {severity?: string; message?: string};
type CompileResult = {result?: Uint8Array; diagnostics?: CompileDiagnostic[]};
let initialized: Promise<unknown> | undefined;

/** Isolated virtual filesystem. No native filesystem or package/network resolver. */
export async function compileBookPdf(input: BookPdfSource, wasm: ArrayBuffer, fonts: Uint8Array[]): Promise<Uint8Array> {
    initialized ??= init({module_or_path: wasm}).catch((error) => { initialized = undefined; throw error; });
    await initialized;
    const builder = new TypstCompilerBuilder();
    builder.set_dummy_access_model();
    await builder.set_package_registry({}, () => {throw new Error('PDF 导出不允许加载 Typst 包。');});
    for (const font of fonts) await builder.add_raw_font(font);
    const compiler = await builder.build();
    try {
        for (const asset of input.assets) compiler.map_shadow(`/${asset.path}`, asset.bytes);
        compiler.add_source('/book.typ', input.source);
        const result = compiler.compile('/book.typ', [], 'pdf', 2) as CompileResult;
        if (!result.result) {
            const details = result.diagnostics?.filter((item) => item.severity === 'error').map((item) => item.message).filter(Boolean).join('；');
            throw new Error(`PDF 排版失败${details ? `：${details}` : '，请检查书稿内容。'}`);
        }
        return result.result;
    } finally {
        compiler.free();
    }
}
