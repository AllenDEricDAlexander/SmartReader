import type {DocumentSession} from '../documents/documentModels';
import type {BlobUrlCache} from './blobUrlCache';
import type {PdfByteCache} from './pdfByteCache';

// Blob snapshots its input synchronously. Preserve subarray boundaries without
// staging an additional PDF-sized buffer. Shared backing stores need a copy.
export function pdfBlob(bytes: Uint8Array): Blob {
    const view = bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(bytes);
    return new Blob([view], {type: 'application/pdf'});
}

export function publishSessionPdf(
    session: Pick<DocumentSession, 'id' | 'documentKey'>,
    bytes: Uint8Array,
    urls: BlobUrlCache,
    cache: PdfByteCache,
): string {
    const url = urls.createForSession(session.id, bytes);
    try {
        cache.set(session.documentKey, bytes);
    } catch (error) {
        urls.revokeForSession(session.id);
        throw error;
    }
    return url;
}
