// @vitest-environment node
import {describe, expect, it, vi} from 'vitest';
import {BlobUrlCache} from './blobUrlCache';
import {PdfByteCache} from './pdfByteCache';
import {pdfBlob, publishSessionPdf} from './pdfResources';

describe('PDF resource ownership', () => {
    it.each([new ArrayBuffer(8), new SharedArrayBuffer(8)])('snapshots only the requested byte range', async buffer => {
        const full = new Uint8Array(buffer);
        full.set([0, 0, 37, 80, 68, 70, 45, 0]);
        const blob = pdfBlob(full.subarray(2, 7));
        full.fill(0);
        expect(blob.type).toBe('application/pdf');
        expect(await blob.text()).toBe('%PDF-');
    });

    it('rejects oversized entries without evicting unrelated files or retaining an obsolete version', () => {
        const cache = new PdfByteCache(3);
        cache.set('kept', Uint8Array.of(1));
        cache.set('replaced', Uint8Array.of(2));
        cache.set('replaced', new Uint8Array(4));
        expect(cache.get('replaced')).toBeNull();
        expect(cache.get('kept')).toEqual(Uint8Array.of(1));
    });

    it('revokes a newly created URL if retaining the byte snapshot fails', () => {
        const urls = new BlobUrlCache();
        const cache = new PdfByteCache();
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        vi.spyOn(cache, 'set').mockImplementation(() => { throw new Error('allocation'); });
        try {
            expect(() => publishSessionPdf({id: 'tab', documentKey: 'paper:A'}, Uint8Array.of(1), urls, cache))
                .toThrow('allocation');
            expect(revoke).toHaveBeenCalledOnce();
            expect(urls.getForSession('tab')).toBeNull();
        } finally {
            revoke.mockRestore();
        }
    });
});
