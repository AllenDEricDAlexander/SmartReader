/** Reverse lookup receives the old document's tokens, so removal never scans unrelated postings. */
export class LibrarySearchPostings {
    private readonly tokens = new Map<string, Map<number, number>>();

    get(token: string): ReadonlyMap<number, number> | undefined {
        return this.tokens.get(token);
    }

    add(id: number, weights: ReadonlyMap<string, number>): void {
        for (const [token, weight] of weights) {
            let posting = this.tokens.get(token);
            if (!posting) {
                posting = new Map();
                this.tokens.set(token, posting);
            }
            posting.set(id, weight);
        }
    }

    remove(id: number, tokens: Iterable<string>): void {
        for (const token of tokens) {
            const posting = this.tokens.get(token);
            if (!posting) continue;
            posting.delete(id);
            if (posting.size === 0) this.tokens.delete(token);
        }
    }
}
