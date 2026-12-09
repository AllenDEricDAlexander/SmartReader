import {describe, expect, it} from 'vitest';
import {createThinkingTagParser} from './thinkingTagParser';

function parse(...chunks: string[]) {
    let answer = '';
    let reasoning = '';
    const parser = createThinkingTagParser((text) => {
        answer += text;
    }, (text) => {
        reasoning += text;
    });
    chunks.forEach(parser.push);
    parser.flush();
    return {answer, reasoning};
}

describe('thinking tag parser', () => {
    it('emits the same answer and reasoning at every split offset', () => {
        const text = 'a < b<ThiNk>甲<THINKING>嵌套</thinking>乙</tHiNk>to<thinking>文本</THINKING>end';
        const expected = {answer: 'a < btoend', reasoning: '甲嵌套乙文本'};
        expect(parse(text)).toEqual(expected);
        for (let index = 0; index <= text.length; index += 1) {
            expect(parse(text.slice(0, index), text.slice(index)), `split at ${index}`).toEqual(expected);
        }
        expect(parse(...text)).toEqual(expected);
    });

    it('retains an unfinished opening prefix separately from the answer', () => {
        expect(parse('结论 <', 'THI')).toEqual({answer: '结论 ', reasoning: '<THI'});
        expect(parse('2 ', '<')).toEqual({answer: '2 <', reasoning: ''});
    });

    it('flushes unclosed thinking text and the truncated closing prefix as reasoning', () => {
        expect(parse('结论 <think>补充', '思考</th', 'ink')).toEqual({answer: '结论 ', reasoning: '补充思考</think'});
        expect(parse('结论 <thinking>补充思考')).toEqual({answer: '结论 ', reasoning: '补充思考'});
    });

    it('keeps reasoning private when a closing tag has the wrong type', () => {
        expect(parse('before <thinking>甲</th', 'ink>乙', '</thinking> after')).toEqual({
            answer: 'before  after', reasoning: '甲</think>乙',
        });
        expect(parse('<think>甲<thinking>乙</think>丙</thinking>丁')).toEqual({
            answer: '', reasoning: '甲乙</think>丙丁',
        });
    });
});
