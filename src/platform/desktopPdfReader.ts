import type {DesktopPathFileSource} from './fileSource';

export type DesktopPdfInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

type DesktopPdfMetadataResponse = {
    path: string;
    name: string;
    fileSize: number;
    modifiedAt: string | null;
};

type RawPdfBytes = ArrayBuffer | Uint8Array | number[];

type DesktopPdfResponse = {
    file: OpenedDesktopPdf;
    wholeArrayBuffer: boolean;
};

type PendingPdfRead = {
    promise: Promise<DesktopPdfResponse>;
    shared: boolean;
};

export type OpenedDesktopPdf = {
    source: DesktopPathFileSource;
    bytes: Uint8Array;
    fileSize: number;
    modifiedAt: string | null;
};

/** Keep compatibility with native binary responses and injected transports. */
export function toPdfBytes(payload: RawPdfBytes): Uint8Array {
    if (payload instanceof Uint8Array) return payload;
    if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
    return Uint8Array.from(payload);
}

async function readDesktopPdf(invoke: DesktopPdfInvoke, path: string): Promise<DesktopPdfResponse> {
    // Preserve the two-command contract: small JSON metadata and raw binary bytes.
    const [metadata, payload] = await Promise.all([
        invoke<DesktopPdfMetadataResponse>('stat_desktop_pdf', {path}),
        invoke<RawPdfBytes>('read_desktop_pdf_bytes', {path}),
    ]);
    return {
        file: {
            source: {kind: 'desktop-path', path: metadata.path, name: metadata.name},
            bytes: toPdfBytes(payload),
            fileSize: metadata.fileSize,
            modifiedAt: metadata.modifiedAt,
        },
        wholeArrayBuffer: payload instanceof ArrayBuffer,
    };
}

/** Only overlapping reads share IPC; settled reads never become a byte cache. */
export function createDesktopPdfReader(invoke: DesktopPdfInvoke, ownsNativeArrayBuffer = false) {
    const pendingReads = new Map<string, PendingPdfRead>();
    return async (path: string): Promise<OpenedDesktopPdf> => {
        let pending = pendingReads.get(path);
        if (!pending) {
            pending = {promise: readDesktopPdf(invoke, path), shared: false};
            pendingReads.set(path, pending);
            const request = pending;
            const release = () => {
                if (pendingReads.get(path) === request) pendingReads.delete(path);
            };
            // Clean up either outcome without creating a rejected finally promise.
            void pending.promise.then(release, release);
        } else {
            pending.shared = true;
        }
        const {file, wholeArrayBuffer} = await pending.promise;
        // Only the native transport hands over a fresh, whole ArrayBuffer. Injected
        // payloads and typed-array views can alias caller-owned or shared storage.
        const reuseBuffer = ownsNativeArrayBuffer && wholeArrayBuffer && !pending.shared;
        return {...file, source: {...file.source}, bytes: reuseBuffer ? file.bytes : new Uint8Array(file.bytes)};
    };
}
