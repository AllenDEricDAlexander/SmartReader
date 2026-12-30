import {afterEach, describe, expect, it, vi} from 'vitest';
import {createTauriBridge} from './tauriBridge';

const defaultInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke: defaultInvoke}));

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return {promise, resolve, reject};
}

const bytes = (version = 1) => new Uint8Array([37, 80, 68, 70, 45, version]);
const metadata = (path: string, version = 1) => ({
    path, name: path.split('/').at(-1)!, fileSize: 6, modifiedAt: `version-${version}`,
});

afterEach(() => { defaultInvoke.mockReset(); });

describe('desktop PDF overlapping reads', () => {
    it('uses exactly two IPCs for twenty overlapping reads and gives each caller independent data', async () => {
        const path = '/tmp/研究 notes #1.pdf';
        const pendingBytes = deferred<Uint8Array>();
        const payload = bytes();
        const invoke = vi.fn().mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve(metadata(path)) : pendingBytes.promise);
        const bridge = createTauriBridge({invoke});
        const requests = Array.from({length: 20}, () => bridge.readDesktopPdf(path));
        expect(invoke.mock.calls).toEqual([
            ['stat_desktop_pdf', {path}], ['read_desktop_pdf_bytes', {path}],
        ]);
        pendingBytes.resolve(payload);
        const results = await Promise.all(requests);
        expect(invoke).toHaveBeenCalledTimes(2);
        expect(new Set(results.map(result => result.bytes.buffer)).size).toBe(20);
        expect(new Set(results.map(result => result.source)).size).toBe(20);
        for (const result of results) expect(result.bytes).toEqual(payload);
        results[0].bytes[0] = 0;
        results[0].source.name = 'changed';
        expect(results[1].bytes).toEqual(bytes());
        expect(results[1].source.name).toBe('研究 notes #1.pdf');
        payload[1] = 0;
        expect(results[1].bytes).toEqual(bytes());
        const firstBuffer = results[0].bytes.buffer;
        if (!(firstBuffer instanceof ArrayBuffer)) throw new Error('Expected transferable PDF bytes');
        structuredClone(results[0].bytes, {transfer: [firstBuffer]});
        expect(results[0].bytes.byteLength).toBe(0);
        expect(results[1].bytes).toEqual(bytes());
    });

    it('coalesces native-open and direct-read calls only after a dialog has selected the same path', async () => {
        const path = '/tmp/opened.pdf';
        const pendingBytes = deferred<ArrayBuffer>();
        const invoke = vi.fn().mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve(metadata(path)) : pendingBytes.promise);
        const open = vi.fn().mockResolvedValue(path);
        const bridge = createTauriBridge({open, invoke});
        const opened = bridge.openNativePdf();
        const direct = bridge.readDesktopPdf(path);
        await Promise.resolve();
        expect(open).toHaveBeenCalledOnce();
        expect(invoke).toHaveBeenCalledTimes(2);
        pendingBytes.resolve(bytes().buffer);
        const [first, second] = await Promise.all([opened, direct]);
        expect(first?.bytes).toEqual(second.bytes);
        expect(first?.bytes.buffer).not.toBe(second.bytes.buffer);
        expect(invoke).toHaveBeenCalledTimes(2);
    });

    it('keeps exact path identities separate and permits unrelated reads to finish independently', async () => {
        const slow = deferred<Uint8Array>();
        const paths = ['/tmp/a/book.pdf', '/tmp/b/book.pdf', '/tmp/a/../a/book.pdf'];
        const invoke = vi.fn().mockImplementation((command: string, args: {path: string}) => {
            if (command === 'stat_desktop_pdf') return Promise.resolve(metadata(args.path));
            return args.path === paths[0] ? slow.promise : Promise.resolve(bytes(2));
        });
        const bridge = createTauriBridge({invoke});
        const first = bridge.readDesktopPdf(paths[0]);
        const second = await bridge.readDesktopPdf(paths[1]);
        const third = await bridge.readDesktopPdf(paths[2]);
        expect(second.source.path).toBe(paths[1]);
        expect(third.source.path).toBe(paths[2]);
        expect(invoke).toHaveBeenCalledTimes(6);
        slow.resolve(bytes());
        expect((await first).source.path).toBe(paths[0]);
        for (const path of paths) {
            expect(invoke).toHaveBeenCalledWith('stat_desktop_pdf', {path});
            expect(invoke).toHaveBeenCalledWith('read_desktop_pdf_bytes', {path});
        }
    });

    it('never shares an in-flight read between different bridge instances', async () => {
        const path = '/tmp/book.pdf';
        const pendingBytes = deferred<Uint8Array>();
        const invoke = vi.fn().mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve(metadata(path)) : pendingBytes.promise);
        const first = createTauriBridge({invoke}).readDesktopPdf(path);
        const second = createTauriBridge({invoke}).readDesktopPdf(path);
        expect(invoke).toHaveBeenCalledTimes(4);
        pendingBytes.resolve(bytes());
        const [one, two] = await Promise.all([first, second]);
        expect(one.bytes.buffer).not.toBe(two.bytes.buffer);
    });

    it.each(['stat_desktop_pdf', 'read_desktop_pdf_bytes'])(
        'releases a failed %s request for retry and discards its late partner response', async failingCommand => {
            const path = '/tmp/retry.pdf';
            const failure = deferred<never>();
            const lateBytes = deferred<Uint8Array>();
            const lateMetadata = deferred<ReturnType<typeof metadata>>();
            let attempt = 0;
            const invoke = vi.fn().mockImplementation((command: string) => {
                if (command === 'stat_desktop_pdf') attempt++;
                if (attempt === 1) {
                    if (command === failingCommand) return failure.promise;
                    return command === 'stat_desktop_pdf' ? lateMetadata.promise : lateBytes.promise;
                }
                return Promise.resolve(command === 'stat_desktop_pdf' ? metadata(path, attempt) : bytes(attempt));
            });
            const bridge = createTauriBridge({invoke});
            const first = bridge.readDesktopPdf(path);
            const second = bridge.readDesktopPdf(path);
            const failed = Promise.allSettled([first, second]);
            expect(invoke).toHaveBeenCalledTimes(2);
            failure.reject(new Error('synthetic read failure'));
            expect((await failed).map(result => result.status)).toEqual(['rejected', 'rejected']);
            const retry = await bridge.readDesktopPdf(path);
            expect(retry.bytes).toEqual(bytes(2));
            expect(retry.modifiedAt).toBe('version-2');
            expect(invoke).toHaveBeenCalledTimes(4);
            lateBytes.resolve(bytes(1));
            lateMetadata.resolve(metadata(path, 1));
            await Promise.resolve();
            expect(retry.bytes).toEqual(bytes(2));
            const fresh = await bridge.readDesktopPdf(path);
            expect(fresh.bytes).toEqual(bytes(3));
            expect(fresh.modifiedAt).toBe('version-3');
            expect(invoke).toHaveBeenCalledTimes(6);
        },
    );

    it('reads fresh disk state on every independent request without retaining successful bytes', async () => {
        const path = '/tmp/fresh.pdf';
        let version = 0;
        const invoke = vi.fn().mockImplementation((command: string) => {
            if (command === 'stat_desktop_pdf') return Promise.resolve(metadata(path, ++version));
            return Promise.resolve(bytes(version));
        });
        const bridge = createTauriBridge({invoke});
        const first = await bridge.readDesktopPdf(path);
        const second = await bridge.readDesktopPdf(path);
        expect(first.bytes).toEqual(bytes(1));
        expect(second.bytes).toEqual(bytes(2));
        expect(second.modifiedAt).toBe('version-2');
        expect(invoke).toHaveBeenCalledTimes(4);
    });

    it('uses the same stat and binary command pair with the default native invoke', async () => {
        const path = '/tmp/default.pdf';
        const pendingBytes = deferred<number[]>();
        defaultInvoke.mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve(metadata(path)) : pendingBytes.promise);
        const bridge = createTauriBridge();
        const first = bridge.readDesktopPdf(path);
        const second = bridge.readDesktopPdf(path);
        expect(defaultInvoke.mock.calls).toEqual([
            ['stat_desktop_pdf', {path}], ['read_desktop_pdf_bytes', {path}],
        ]);
        pendingBytes.resolve(Array.from(bytes()));
        const files = await Promise.all([first, second]);
        expect(files.map(file => file.source.path)).toEqual([path, path]);
        expect(files[0].bytes).toEqual(bytes());
        expect(files[0].bytes.buffer).not.toBe(files[1].bytes.buffer);
    });
});

describe('desktop PDF transport buffer ownership', () => {
    it('adopts a single native 128 MiB ArrayBuffer without any full-file slice', async () => {
        const path = '/tmp/native-large.pdf';
        const transport = new ArrayBuffer(128 * 1024 * 1024);
        const view = new Uint8Array(transport);
        view.set([37, 80, 68, 70, 45]);
        view[view.length - 1] = 77;
        defaultInvoke.mockImplementation((command: string) => Promise.resolve(command === 'stat_desktop_pdf'
            ? {...metadata(path), fileSize: transport.byteLength} : transport));
        const slice = vi.spyOn(Uint8Array.prototype, 'slice');
        try {
            const file = await createTauriBridge().readDesktopPdf(path);
            expect(file.bytes.buffer).toBe(transport);
            expect(file.bytes.byteOffset).toBe(0);
            expect(file.bytes.byteLength).toBe(128 * 1024 * 1024);
            expect(file.fileSize).toBe(file.bytes.byteLength);
            expect(file.bytes[0]).toBe(37);
            expect(file.bytes[file.bytes.length - 1]).toBe(77);
            expect(slice).not.toHaveBeenCalled();
            expect(defaultInvoke).toHaveBeenCalledTimes(2);
        } finally {
            slice.mockRestore();
        }
    });

    it('copies a shared native ArrayBuffer for every overlapping consumer', async () => {
        const path = '/tmp/native-shared.pdf';
        const transport = bytes().buffer;
        const pending = deferred<ArrayBuffer>();
        defaultInvoke.mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve(metadata(path)) : pending.promise);
        const bridge = createTauriBridge();
        const requests = [bridge.readDesktopPdf(path), bridge.readDesktopPdf(path)];
        pending.resolve(transport);
        const [first, second] = await Promise.all(requests);
        expect(first.bytes.buffer).not.toBe(transport);
        expect(second.bytes.buffer).not.toBe(transport);
        expect(first.bytes.buffer).not.toBe(second.bytes.buffer);
        first.bytes[0] = 0;
        expect(second.bytes).toEqual(bytes());
        expect(new Uint8Array(transport)).toEqual(bytes());
        const firstBuffer = first.bytes.buffer;
        if (!(firstBuffer instanceof ArrayBuffer)) throw new Error('Expected transferable PDF bytes');
        structuredClone(first.bytes, {transfer: [firstBuffer]});
        expect(first.bytes.byteLength).toBe(0);
        expect(second.bytes).toEqual(bytes());
        expect(defaultInvoke).toHaveBeenCalledTimes(2);
    });

    it.each(['whole typed array', 'subarray'])('copies a native %s instead of adopting its storage', async shape => {
        const path = '/tmp/native-view.pdf';
        const backing = new Uint8Array([99, ...bytes(), 88]);
        const payload = shape === 'subarray' ? backing.subarray(1, 7) : bytes();
        defaultInvoke.mockImplementation((command: string) => Promise.resolve(command === 'stat_desktop_pdf'
            ? metadata(path) : payload));
        const file = await createTauriBridge().readDesktopPdf(path);
        expect(file.bytes).toEqual(bytes());
        expect(file.bytes.buffer).not.toBe(payload.buffer);
        expect(file.bytes.byteOffset).toBe(0);
        expect(file.bytes.buffer.byteLength).toBe(file.bytes.byteLength);
        payload[0] = 0;
        expect(file.bytes[0]).toBe(37);
        expect(backing[0]).toBe(99);
        expect(backing[backing.length - 1]).toBe(88);
    });

    it('copies injected ArrayBuffers even when separate paths reuse the same backing storage', async () => {
        const transport = bytes().buffer;
        const invoke = vi.fn().mockImplementation((command: string, args: {path: string}) =>
            Promise.resolve(command === 'stat_desktop_pdf' ? metadata(args.path) : transport));
        const bridge = createTauriBridge({invoke});
        const [first, second] = await Promise.all([
            bridge.readDesktopPdf('/tmp/a/shared.pdf'), bridge.readDesktopPdf('/tmp/b/shared.pdf'),
        ]);
        expect(first.bytes.buffer).not.toBe(transport);
        expect(second.bytes.buffer).not.toBe(transport);
        expect(first.bytes.buffer).not.toBe(second.bytes.buffer);
        first.bytes[0] = 0;
        new Uint8Array(transport)[1] = 0;
        expect(second.bytes).toEqual(bytes());
        expect(invoke).toHaveBeenCalledTimes(4);
    });

    it('adopts a fresh native buffer for each independent read without retaining stale bytes', async () => {
        const path = '/tmp/native-fresh.pdf';
        const transports = [bytes(1).buffer, bytes(2).buffer];
        let version = 0;
        defaultInvoke.mockImplementation((command: string) => {
            if (command === 'stat_desktop_pdf') return Promise.resolve(metadata(path, ++version));
            return Promise.resolve(transports[version - 1]);
        });
        const bridge = createTauriBridge();
        const first = await bridge.readDesktopPdf(path);
        const second = await bridge.readDesktopPdf(path);
        expect(first.bytes.buffer).toBe(transports[0]);
        expect(second.bytes.buffer).toBe(transports[1]);
        expect(first.bytes).toEqual(bytes(1));
        expect(second.bytes).toEqual(bytes(2));
        expect(defaultInvoke).toHaveBeenCalledTimes(4);
    });
});

describe('desktop PDF Buffer copy isolation', () => {
    it.each(['single', 'overlapping'])('isolates view-returning slice subclasses for %s requests', async mode => {
        class ViewSliceBytes extends Uint8Array<ArrayBuffer> {
            override slice(start?: number, end?: number) {
                return this.subarray(start, end);
            }
        }
        const path = '/tmp/view-slice.pdf';
        const expected = [37, 80, 68, 70, 45];
        const backing = new ViewSliceBytes(new ArrayBuffer(expected.length + 2));
        backing.set([99, ...expected, 88]);
        const payload = backing.subarray(1, 6);
        const pending = deferred<Uint8Array>();
        const invoke = vi.fn().mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve({...metadata(path), fileSize: payload.byteLength}) : pending.promise);
        const bridge = createTauriBridge({invoke});
        const firstRequest = bridge.readDesktopPdf(path);
        const secondRequest = mode === 'overlapping' ? bridge.readDesktopPdf(path) : undefined;
        pending.resolve(payload);
        const first = await firstRequest;
        const second = await secondRequest;
        first.bytes[0] = 1;
        expect(Array.from(backing)).toEqual([99, ...expected, 88]);
        if (second) {
            expect(Array.from(second.bytes)).toEqual(expected);
            expect(second.bytes.buffer).not.toBe(first.bytes.buffer);
        }
        payload[1] = 2;
        expect(first.bytes[1]).toBe(80);
        if (second) expect(second.bytes[1]).toBe(80);
        expect(first.bytes.buffer.byteLength).toBe(expected.length);
        expect(first.bytes.byteOffset).toBe(0);
        expect(first.bytes.constructor).toBe(Uint8Array);
        expect(invoke).toHaveBeenCalledTimes(2);
    });

    it.each(['single', 'overlapping'])('isolates Buffer payloads for %s requests', async mode => {
        const {Buffer} = await import('node:buffer');
        const path = '/tmp/buffer.pdf';
        const expected = [37, 80, 68, 70, 45];
        const payload = Buffer.from(expected);
        const pending = deferred<Uint8Array>();
        const invoke = vi.fn().mockImplementation((command: string) => command === 'stat_desktop_pdf'
            ? Promise.resolve({...metadata(path), fileSize: payload.byteLength}) : pending.promise);
        const bridge = createTauriBridge({invoke});
        const firstRequest = bridge.readDesktopPdf(path);
        const secondRequest = mode === 'overlapping' ? bridge.readDesktopPdf(path) : undefined;
        pending.resolve(payload);
        const first = await firstRequest;
        const second = await secondRequest;
        expect(Array.from(first.bytes)).toEqual(expected);
        first.bytes[0] = 1;
        expect(Array.from(payload)).toEqual(expected);
        if (second) expect(Array.from(second.bytes)).toEqual(expected);
        payload[1] = 2;
        expect(first.bytes[1]).toBe(80);
        if (second) {
            expect(second.bytes[1]).toBe(80);
            second.bytes[2] = 3;
            expect(first.bytes[2]).toBe(68);
            expect(payload[2]).toBe(68);
            expect(second.bytes.buffer).not.toBe(first.bytes.buffer);
        }
        expect(first.bytes.buffer).not.toBe(payload.buffer);
        expect(first.bytes.buffer.byteLength).toBe(expected.length);
        expect(first.bytes.constructor).toBe(Uint8Array);
        expect(invoke).toHaveBeenCalledTimes(2);
    });

    it('copies only the effective Buffer subview and excludes pooled surrounding storage', async () => {
        const {Buffer} = await import('node:buffer');
        const path = '/tmp/buffer-view.pdf';
        const expected = [37, 80, 68, 70, 45];
        const backing = Buffer.from([99, ...expected, 88]);
        const payload = backing.subarray(1, 6);
        const invoke = vi.fn().mockImplementation((command: string) => Promise.resolve(command === 'stat_desktop_pdf'
            ? {...metadata(path), fileSize: payload.byteLength} : payload));
        const file = await createTauriBridge({invoke}).readDesktopPdf(path);
        expect(Array.from(file.bytes)).toEqual(expected);
        expect(file.bytes.byteOffset).toBe(0);
        expect(file.bytes.buffer.byteLength).toBe(expected.length);
        file.bytes[0] = 1;
        expect(Array.from(backing)).toEqual([99, ...expected, 88]);
        expect(file.bytes.constructor).toBe(Uint8Array);
        expect(invoke).toHaveBeenCalledTimes(2);
    });
});
