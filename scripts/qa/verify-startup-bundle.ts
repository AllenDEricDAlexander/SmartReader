/** Run after bun run build. Optional arguments: current dist, previous dist.
 * Measures JavaScript loaded by the entry and its static imports, plus initial
 * stylesheets. A dynamic import in the source text does not count as a download. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {gzipSync} from 'node:zlib';

const scanner = new Bun.Transpiler({loader: 'js'});

function measure(directory: string) {
    const root = resolve(directory);
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    const queue: string[] = [];
    const initial = new Set<string>();
    const viewers = new Set<string>();
    function asset(parent: string, resource: string) {
        const file = resource.startsWith('/') ? resolve(root, resource.slice(1)) : resolve(parent, resource);
        assert.ok(!relative(root, file).startsWith('..'), 'Expected a local build resource');
        return file;
    }
    for (const [element] of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
        if (!/^<script\b/i.test(element) && !/\brel=["'](?:modulepreload|stylesheet)["']/i.test(element)) continue;
        const path = element.match(/\b(?:src|href)=["']([^"'?#]+)/i)?.[1];
        if (path) queue.push(asset(root, path));
    }
    const icon = html.match(/<link\b[^>]*rel=["']icon["'][^>]*href=["']([^"'?#]+)/i)?.[1];
    assert.ok(icon, 'Missing local app icon');
    const iconBytes = readFileSync(asset(root, icon)).byteLength;
    let js = 0, css = 0, compressedJs = 0, compressedCss = 0;
    let eagerWorker = false;
    for (const file of queue) {
        if (initial.has(file)) continue;
        initial.add(file);
        const bytes = readFileSync(file);
        if (file.endsWith('.css')) {
            css += bytes.byteLength;
            compressedCss += gzipSync(bytes).byteLength;
            continue;
        }
        assert.ok(/\.m?js$/.test(file));
        js += bytes.byteLength;
        compressedJs += gzipSync(bytes).byteLength;
        const code = bytes.toString('utf8');
        if (code.includes('pdf.worker.min.mjs') || code.includes('GlobalWorkerOptions')) eagerWorker = true;
        for (const entry of scanner.scanImports(code)) {
            if (entry.kind === 'import-statement') queue.push(asset(dirname(file), entry.path));
            if (entry.kind === 'dynamic-import' && /\/PdfViewerBridge[-.]/.test(entry.path)) {
                viewers.add(asset(dirname(file), entry.path));
            }
        }
    }
    assert.ok(js && css, 'Missing production entry or stylesheet');
    const deferredViewer = [...viewers].some(file =>
        !initial.has(file) && readFileSync(file, 'utf8').includes('pdf.worker.min.mjs'));
    return {js, compressedJs, css, compressedCss, iconBytes, deferredViewer, eagerWorker};
}

const current = measure(process.argv[2] ?? 'dist');
const previous = process.argv[3] ? measure(process.argv[3]) : undefined;
console.log(JSON.stringify({current, previous}, null, 2));
assert.ok(current.deferredViewer, 'The PDF renderer must have a separate, resolvable dynamic entry');
assert.ok(!current.eagerWorker, 'The static entry must not initialize PDF.js');
if (previous) assert.ok(current.js < previous.js, 'Expected a smaller initial JavaScript graph');
