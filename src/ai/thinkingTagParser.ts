const thinkingTags = ['<think>', '</think>', '<thinking>', '</thinking>'];
const maxTagLength = Math.max(...thinkingTags.map((tag) => tag.length));

/** Separates inline reasoning while retaining only a possible tag prefix between chunks. */
export function createThinkingTagParser(onAnswer: (text: string) => void, onReasoning: (text: string) => void) {
    let pending = '';
    const openTags: string[] = [];
    const emit = (text: string) => {
        if (text) (openTags.length ? onReasoning : onAnswer)(text);
    };

    return {
        push(text: string) {
            const input = pending + text;
            pending = '';
            let start = 0;
            for (let at = input.indexOf('<'); at >= 0; at = input.indexOf('<', at + 1)) {
                const candidate = input.slice(at, at + maxTagLength).toLowerCase();
                const tag = thinkingTags.find((value) => candidate.startsWith(value));
                if (tag) {
                    emit(input.slice(start, at));
                    if (tag[1] !== '/') openTags.push(tag);
                    else if (openTags.at(-1) === `<${tag.slice(2)}`) openTags.pop();
                    else onReasoning(input.slice(at, at + tag.length));
                    start = at + tag.length;
                    at = start - 1;
                } else if (thinkingTags.some((value) => value.startsWith(candidate))) {
                    emit(input.slice(start, at));
                    pending = input.slice(at);
                    return;
                }
            }
            emit(input.slice(start));
        },
        flush() {
            // Preserve truncated delimiters without adding them to the visible answer.
            if (pending.length > 1) onReasoning(pending);
            else emit(pending); // A lone '<' can be prose or math.
            pending = '';
        },
    };
}
