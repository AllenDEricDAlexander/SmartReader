/** Records the interval from the first reasoning chunk to the first answer chunk. */
export function createThinkingTimer() {
    let startedAt: number | undefined;
    let durationMs: number | undefined;
    let finished = false;

    return {
        get startedAt() {
            return startedAt;
        },
        get durationMs() {
            return durationMs;
        },
        start() {
            if (!finished) startedAt ??= Date.now();
        },
        finish() {
            if (finished) return;
            finished = true;
            if (startedAt !== undefined) durationMs = Math.max(0, Date.now() - startedAt);
        },
    };
}
