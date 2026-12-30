import {pdfBlob} from './pdfResources';

export class BlobUrlCache {
    private readonly urlsBySession = new Map<string, string>();

    createForSession(sessionId: string, bytes: Uint8Array): string {
        const url = URL.createObjectURL(pdfBlob(bytes));
        this.revokeForSession(sessionId);
        this.urlsBySession.set(sessionId, url);
        return url;
    }

    getForSession(sessionId: string): string | null {
        return this.urlsBySession.get(sessionId) ?? null;
    }

    revokeForSession(sessionId: string): void {
        const existing = this.urlsBySession.get(sessionId);

        if (!existing) {
            return;
        }

        URL.revokeObjectURL(existing);
        this.urlsBySession.delete(sessionId);
    }

    clear(): void {
        for (const url of this.urlsBySession.values()) {
            URL.revokeObjectURL(url);
        }

        this.urlsBySession.clear();
    }
}
