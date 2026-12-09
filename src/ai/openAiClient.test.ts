import {afterEach, describe, expect, it, vi} from 'vitest';
import type {AiProviderProfile} from '../library/libraryModels';
import type {AiHttpRequest, AiHttpResponse, AiStreamTransport} from './aiTransport';
import {
    type AiMessage,
    estimateTokenUsage,
    failureStatus,
    normalizeBaseUrl,
    providerDetail,
    readSseEvents,
    requestAiJson,
    requestCompletion,
    streamCompletion,
} from './openAiClient';
import {aiUsageApi, observeAiUsage} from './aiUsageTracker';

afterEach(() => vi.useRealTimers());

const provider: AiProviderProfile = {
    id: 'custom-provider',
    name: 'Compatible provider',
    baseUrl: 'https://provider.example/custom/v1/',
    model: 'configured-model',
    savedKey: null,
};
const apiKey = 'test-secret-key';
const messages: AiMessage[] = [
    {role: 'system', content: 'Analyze supplied evidence.'},
    {role: 'user', content: 'Scientific document excerpt.'},
];

function response(content = 'A supported conclusion.'): AiHttpResponse {
    return {status: 200, body: JSON.stringify({choices: [{message: {role: 'assistant', content}}]})};
}

describe('OpenAI-compatible client', () => {
    it('disables default thinking for Alibaba Qwen3.8-27B synchronous calls without adding vendor fields to other hosts', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: '{"choices":[{"message":{"content":"answer"}}]}'
        }));
        await requestCompletion({
            ...provider,
            baseUrl: 'https://llm-test.cn-beijing.maas.aliyuncs.com/v1',
            model: 'qwen3.8-27b'
        }, apiKey, messages, {transport});
        expect(transport.mock.calls[0][0].body).toMatchObject({stream: false, enable_thinking: false});
        await requestCompletion({...provider, model: 'qwen3.8-27b'}, apiKey, messages, {transport});
        expect(transport.mock.calls[1][0].body).not.toHaveProperty('enable_thinking');
    });

    it('sends configured output budget and zero temperature, keeping context window local', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => response());
        await requestCompletion({
            ...provider,
            maxTokens: 8192,
            contextWindow: 128_000,
            temperature: 0
        }, apiKey, messages, {transport});
        expect(transport.mock.calls[0][0].body).toEqual({
            model: provider.model,
            messages,
            stream: false,
            max_tokens: 8192,
            temperature: 0
        });
    });

    it('honors an explicit thinking mode on a supported Alibaba model', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => response());
        const qwen = {...provider, baseUrl: 'https://research.cn-beijing.maas.aliyuncs.com/v1', model: 'qwen3.8-27b'};
        await requestCompletion({...qwen, thinkingMode: 'enabled'}, apiKey, messages, {transport});
        expect(transport.mock.calls[0][0].body).toMatchObject({stream: false, enable_thinking: true});
        await requestCompletion({
            ...qwen,
            model: 'qwen3.8-2.4t-a95b',
            thinkingMode: 'disabled'
        }, apiKey, messages, {transport});
        expect(transport.mock.calls[1][0].body).not.toHaveProperty('enable_thinking');
        await requestCompletion({
            ...qwen,
            baseUrl: 'https://api.openai.com/v1',
            thinkingMode: 'disabled'
        }, apiKey, messages, {transport});
        expect(transport.mock.calls[2][0].body).not.toHaveProperty('enable_thinking');
    });

    it('returns the non-streamed answer without inline thinking and reports sanitized reasoning and actual usage', async () => {
        const reasoning = vi.fn();
        const usage = vi.fn();
        const transport = vi.fn().mockResolvedValue({
            status: 200, body: JSON.stringify({
                choices: [{
                    message: {
                        reasoning: `Structured ${apiKey}. `,
                        content: `<ThInKiNg>Inline ${apiKey}.</tHiNkInG>Answer ${apiKey}.`
                    }
                }],
                usage: {
                    prompt_tokens: 50, completion_tokens: 100, total_tokens: 150,
                    completion_tokens_details: {reasoning_tokens: 60}, prompt_tokens_details: {cached_tokens: 25}
                },
            })
        });
        await expect(requestCompletion(provider, apiKey, messages, {transport, onReasoning: reasoning, onUsage: usage}))
            .resolves.toBe('Answer [已隐藏 API Key].');
        expect(reasoning).toHaveBeenCalledExactlyOnceWith('Structured [已隐藏 API Key]. Inline [已隐藏 API Key].');
        expect(usage).toHaveBeenCalledExactlyOnceWith({
            promptTokens: 50,
            completionTokens: 100,
            totalTokens: 150,
            reasoningTokens: 60,
            cachedTokens: 25
        });
    });

    it('estimates mixed-language usage including reasoning when the provider omits it', async () => {
        const input: AiMessage[] = [{role: 'user', content: '中文词abcdefgh'}];
        const usage = vi.fn();
        const reasoning = vi.fn();
        const transport = vi.fn().mockResolvedValue({
            status: 200, body: JSON.stringify({
                choices: [{message: {reasoning_content: '甲乙丙', content: 'abcdefgh'}}],
            })
        });
        await expect(requestCompletion(provider, apiKey, input, {
            transport,
            onUsage: usage,
            onReasoning: reasoning
        })).resolves.toBe('abcdefgh');
        expect(reasoning).toHaveBeenCalledExactlyOnceWith('甲乙丙');
        expect(estimateTokenUsage(input, 'abcdefgh', '甲乙丙')).toEqual({
            promptTokens: 4,
            completionTokens: 4,
            totalTokens: 8,
            reasoningTokens: 2,
            estimated: true
        });
        expect(usage).toHaveBeenCalledExactlyOnceWith({
            promptTokens: 4,
            completionTokens: 4,
            totalTokens: 8,
            reasoningTokens: 2,
            estimated: true
        });
    });
    it.each([
        ['https://provider.example/v1', 'https://provider.example/v1/chat/completions'],
        ['https://provider.example/custom/prefix/', 'https://provider.example/custom/prefix/chat/completions'],
        ['https://provider.example/v1/chat/completions/', 'https://provider.example/v1/chat/completions'],
        ['http://localhost:11434/v1', 'http://localhost:11434/v1/chat/completions'],
        ['http://[::1]:8000/api/', 'http://[::1]:8000/api/chat/completions'],
        // A bare host gets the version prefix these services expose, which turns
        // the most common pasted address from a silent 404 into a working one.
        [' https://provider.example/ ', 'https://provider.example/v1/chat/completions'],
        ['https://api.deepseek.com', 'https://api.deepseek.com/v1/chat/completions'],
    ])('normalizes %s and remains idempotent', (input, expected) => {
        expect(normalizeBaseUrl(input)).toBe(expected);
        expect(normalizeBaseUrl(expected)).toBe(expected);
    });

    it.each([
        '', 'provider.example/v1', 'ftp://provider.example/v1', 'javascript:alert(1)',
        'https://username:test-secret-key@provider.example/v1',
        'https://provider.example/v1?key=test-secret-key', 'https://provider.example/v1#test-secret-key',
        'https://provider.example/v1?', 'https://provider.example/v1#',
        'https://provider.\nexample/v1',
    ])('rejects invalid or credential-bearing URL without echoing it: %s', (input) => {
        expect(() => normalizeBaseUrl(input)).toThrow();
        try {
            normalizeBaseUrl(input);
        } catch (error) {
            expect(String(error)).not.toContain(apiKey);
        }
    });

    it('sends only the widely supported model/messages/stream body and a unique request id', async () => {
        const transport = vi.fn().mockResolvedValue(response());
        await expect(requestCompletion(provider, ` ${apiKey} `, messages, {transport})).resolves.toBe('A supported conclusion.');
        const [request, signal] = transport.mock.calls[0] as [AiHttpRequest, AbortSignal];
        expect(request).toEqual({
            url: 'https://provider.example/custom/v1/chat/completions',
            apiKey,
            body: {model: provider.model, messages, stream: false},
            timeoutMs: 120_000,
            requestId: expect.any(String),
        });
        expect(request.requestId).toMatch(/^[a-z0-9_-]+$/i);
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(request.body.messages).not.toBe(messages);
        await requestCompletion(provider, apiKey, messages, {transport});
        expect(transport.mock.calls[1][0].requestId).not.toBe(request.requestId);
    });

    it.each(['', '  '])('accepts a keyless chat request with API Key %j', async (key) => {
        const transport = vi.fn().mockResolvedValue(response());
        await expect(requestCompletion(provider, key, messages, {transport})).resolves.toBe('A supported conclusion.');
        expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({apiKey: ''}), expect.any(AbortSignal));
    });

    it('rejects invalid keys, missing models and messages, and invalid timeouts before any dispatch', async () => {
        const transport = vi.fn();
        for (const invalidKey of ['injected\nheader', `${apiKey}\n`, '\u0000', 'secret\u007f']) {
            await expect(requestCompletion(provider, invalidKey, messages, {transport})).rejects.toThrow('控制字符');
        }
        await expect(requestCompletion({
            ...provider,
            model: ' '
        }, apiKey, messages, {transport})).rejects.toThrow('模型');
        await expect(requestCompletion(provider, apiKey, [], {transport})).rejects.toThrow('消息');
        for (const timeoutMs of [0, 999, 120_001, Number.NaN, Number.POSITIVE_INFINITY]) {
            await expect(requestCompletion(provider, apiKey, messages, {transport, timeoutMs})).rejects.toThrow('超时');
        }
        expect(transport).not.toHaveBeenCalled();
    });

    it('rejects control characters in a token sent through the shared JSON client', async () => {
        const transport = vi.fn();
        await expect(requestAiJson('http://localhost:8000/v1/embeddings', `${apiKey}\r\n`, {}, {transport}))
            .rejects.toThrow('控制字符');
        expect(transport).not.toHaveBeenCalled();
    });

    it('guides a keyless user to AI settings if the provider requires authorization', async () => {
        const transport = vi.fn().mockResolvedValue({
            status: 401,
            body: '{"error":{"message":"Authorization required"}}'
        });
        await expect(requestCompletion(provider, '', messages, {transport})).rejects.toMatchObject({
            status: 401,
            message: expect.stringMatching(/需要有效的 API Key.*AI 设置.*HTTP 401/),
        });
        expect(transport).toHaveBeenCalledOnce();
    });

    it.each([
        [401, 'API Key'], [403, '权限'], [429, '限额'], [500, '服务'], [503, '服务'], [404, '接口'], [400, '参数'],
    ])('explains HTTP %s without returning any server error body or retrying', async (status, message) => {
        const transport = vi.fn().mockResolvedValue({
            status,
            body: JSON.stringify({error: {message: `${apiKey} private-document-text`}})
        });
        const error = await requestCompletion(provider, apiKey, messages, {transport}).catch((failure: unknown) => failure);
        expect(String(error)).toContain(message);
        expect(String(error)).not.toContain(apiKey);
        expect(String(error)).not.toContain('private-document-text');
        expect(transport).toHaveBeenCalledOnce();
    });

    it.each([
        'invalid JSON test-secret-key', 'null', '{}', '{"choices":[]}',
        '{"choices":[{"message":{"content":null}}]}',
        '{"choices":[{"message":{"content":[{"type":"text","text":"unsupported"}]}}]}',
        '{"choices":[{"message":{"content":"  "}}]}',
    ])('rejects malformed or missing text responses without echoing content', async (body) => {
        const transport = vi.fn().mockResolvedValue({status: 200, body});
        const error = await requestCompletion(provider, apiKey, messages, {transport}).catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).not.toContain(apiKey);
    });

    it('redacts an exact API key echoed inside an otherwise successful response', async () => {
        const transport = vi.fn().mockResolvedValue(response(`Before ${apiKey}, after ${apiKey}.`));
        const content = await requestCompletion(provider, apiKey, messages, {transport});
        expect(content).toContain('Before');
        expect(content).toContain('after');
        expect(content).not.toContain(apiKey);
    });

    it('sanitizes arbitrary transport exceptions rather than leaking messages or causes', async () => {
        const transport = vi.fn().mockRejectedValue(new Error(`Network failure: ${apiKey}`, {cause: `private text ${apiKey}`}));
        const error = await requestCompletion(provider, apiKey, messages, {transport}).catch((failure: unknown) => failure);
        expect(String(error)).not.toContain(apiKey);
        expect(error).not.toHaveProperty('cause');
        expect(transport).toHaveBeenCalledOnce();
    });

    it('skips a pre-cancelled request', async () => {
        const controller = new AbortController();
        controller.abort();
        const transport = vi.fn();
        await expect(requestCompletion(provider, apiKey, messages, {
            transport,
            signal: controller.signal
        })).rejects.toMatchObject({name: 'AbortError'});
        expect(transport).not.toHaveBeenCalled();
    });

    it('cancels even when an injected transport ignores its signal and later completes', async () => {
        const controller = new AbortController();
        let complete: (value: AiHttpResponse) => void = () => undefined;
        const transport = vi.fn().mockImplementation(() => new Promise<AiHttpResponse>((resolve) => {
            complete = resolve;
        }));
        const result = requestCompletion(provider, apiKey, messages, {transport, signal: controller.signal});
        controller.abort();
        await expect(result).rejects.toMatchObject({name: 'AbortError'});
        expect((transport.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
        complete(response('late result'));
        await Promise.resolve();
    });

    it('suppresses non-stream reasoning and usage when cancelled as the decoded JSON returns', async () => {
        const controller = new AbortController();
        const onReasoning = vi.fn();
        const onUsage = vi.fn();
        const completion = requestCompletion(provider, apiKey, messages, {
            signal: controller.signal, onReasoning, onUsage,
            transport: async () => ({
                status: 200, body: JSON.stringify({
                    choices: [{message: {reasoning: 'Reasoning', content: 'Answer'}}],
                })
            }),
        });
        queueMicrotask(() => queueMicrotask(() => controller.abort()));
        await expect(completion).rejects.toMatchObject({name: 'AbortError'});
        expect(onReasoning).not.toHaveBeenCalled();
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('enforces timeout locally and aborts the native transport without retrying', async () => {
        vi.useFakeTimers();
        const transport = vi.fn().mockReturnValue(new Promise(() => undefined));
        const result = requestCompletion(provider, apiKey, messages, {transport, timeoutMs: 1000});
        const rejection = expect(result).rejects.toMatchObject({name: 'TimeoutError'});
        await vi.advanceTimersByTimeAsync(1000);
        await rejection;
        expect((transport.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
        expect(transport).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('streaming chat completions', () => {
    const frames = (...payloads: string[]) => payloads.map((payload) => `data: ${payload}\n\n`).join('');
    const delta = (content: string) => JSON.stringify({choices: [{delta: {content}}]});

    function streamOf(chunks: string[], status = 200): AiStreamTransport {
        return async (_request, onEvent) => {
            onEvent({kind: 'status', status});
            for (const chunk of chunks) onEvent({kind: 'chunk', data: chunk});
            onEvent({kind: 'end'});
        };
    }

    it('splits server-sent events across arbitrary chunk boundaries', () => {
        const first = readSseEvents('data: {"a":1}\n\ndata: par');
        expect(first).toEqual({payloads: ['{"a":1}'], rest: 'data: par'});
        const second = readSseEvents(`${first.rest}tial\n\n: keepalive\n\ndata: [DONE]\n\n`);
        expect(second).toEqual({payloads: ['partial', '[DONE]'], rest: ''});
    });

    it('delivers deltas in order and returns the joined answer', async () => {
        const deltas: string[] = [];
        const transport = streamOf([`${frames(delta('注意'))}data: `, `${JSON.stringify({choices: [{delta: {content: '力。'}}]})}\n\n`, frames('[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {transport, onDelta: (text) => deltas.push(text)}))
            .resolves.toBe('注意力。');
        expect(deltas).toEqual(['注意', '力。']);
    });

    it('streams answer and reasoning without key redaction when the API Key is empty', async () => {
        const events: string[] = [];
        const transport = vi.fn(streamOf([
            frames(JSON.stringify({choices: [{delta: {reasoning_content: '核对证据。'}}]})),
            frames(delta('研究'), delta('结论。'), '[DONE]'),
        ]));
        await expect(streamCompletion(provider, '', messages, {
            transport,
            onDelta: (text) => events.push(text),
            onReasoning: (text) => events.push(text),
        })).resolves.toBe('研究结论。');
        expect(events).toEqual(['核对证据。', '研究', '结论。']);
        expect(transport.mock.calls[0][0].apiKey).toBe('');
    });

    it('asks for a streamed response and keeps the request envelope unchanged otherwise', async () => {
        const transport = vi.fn(streamOf([frames(delta('ok'), '[DONE]')]));
        await streamCompletion(provider, apiKey, messages, {transport});
        expect(transport.mock.calls[0][0]).toEqual({
            url: 'https://provider.example/custom/v1/chat/completions',
            apiKey,
            body: {model: provider.model, messages, stream: true, stream_options: {include_usage: true}},
            timeoutMs: 120_000,
            requestId: expect.any(String),
        });
    });

    it('requests usage together with generation controls on a supported streaming model', async () => {
        const transport = vi.fn(streamOf([frames(delta('ok'), '[DONE]')]));
        await streamCompletion({
            ...provider, baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
            model: 'qwen3.8-flash', temperature: 1.2, maxTokens: 4096, contextWindow: 32_768, thinkingMode: 'disabled'
        }, apiKey, messages, {transport});
        expect(transport.mock.calls[0][0].body).toEqual({
            model: 'qwen3.8-flash', messages, stream: true,
            stream_options: {include_usage: true}, max_tokens: 4096, temperature: 1.2, enable_thinking: false
        });
    });

    it('separates case-insensitive tags split across both SSE frames and native chunks', async () => {
        const text = 'before <ThInK>alpha</tHiNk> mid <THINKING>beta</thinking> after';
        const encoded = frames(...[...text].map(delta), '[DONE]');
        const transport = streamOf([...encoded.matchAll(/.{1,17}/gs)].map(([part]) => part));
        const answers: string[] = [];
        const thoughts: string[] = [];
        await expect(streamCompletion(provider, apiKey, messages, {
            transport, onDelta: (chunk) => answers.push(chunk), onReasoning: (chunk) => thoughts.push(chunk),
        })).resolves.toBe('before  mid  after');
        expect(answers.join('')).toBe('before  mid  after');
        expect(thoughts.join('')).toBe('alphabeta');
    });

    it('retains unclosed thinking prose and the unfinished closing delimiter as reasoning', async () => {
        const answer = vi.fn();
        const thoughts: string[] = [];
        const transport = streamOf([frames(delta('answer <think>partial'), delta(' thought</thi'), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {
            transport, onDelta: answer, onReasoning: (text) => thoughts.push(text),
        })).resolves.toBe('answer ');
        expect(answer).toHaveBeenCalledExactlyOnceWith('answer ');
        expect(thoughts.join('')).toBe('partial thought</thi');
    });

    it('preserves ordinary comparison text while withholding a truncated opening delimiter', async () => {
        const answer: string[] = [];
        const thoughts: string[] = [];
        const transport = streamOf([frames(delta('2 <'), delta(' 3 and 3 <'), delta('= 4 <thi'), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onDelta: (text) => answer.push(text), onReasoning: (text) => thoughts.push(text),
        }))
            .resolves.toBe('2 < 3 and 3 <= 4 ');
        expect(answer.join('')).toBe('2 < 3 and 3 <= 4 ');
        expect(thoughts.join('')).toBe('<thi');
    });

    it('reads reasoning from message-shaped SSE payloads before the answer and collects a final usage-only frame', async () => {
        const events: Array<string | object> = [];
        const transport = streamOf([frames(JSON.stringify({
                choices: [{
                    message: {
                        reasoning_content: '',
                        reasoning: 'Reason first.',
                        content: 'Then answer.'
                    }
                }]
            }),
            JSON.stringify({
                choices: [], usage: {
                    prompt_tokens: 12, completion_tokens: 9, total_tokens: 21,
                    prompt_tokens_details: {cached_tokens: 0}, completion_tokens_details: {reasoning_tokens: 4}
                }
            }), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onReasoning: (text) => events.push(text),
            onDelta: (text) => events.push(text),
            onUsage: (usage) => events.push(usage),
        })).resolves.toBe('Then answer.');
        expect(events).toEqual(['Reason first.', 'Then answer.', {
            promptTokens: 12,
            completionTokens: 9,
            totalTokens: 21,
            reasoningTokens: 4,
            cachedTokens: 0
        }]);
    });

    it.each([400, 422])('retries HTTP %s once without stream_options and estimates usage for a legacy gateway', async (status) => {
        const transport = vi.fn<AiStreamTransport>()
            .mockImplementationOnce(streamOf(['{"error":{"message":"unknown stream_options"}}'], status))
            .mockImplementationOnce(streamOf([frames(delta('<think>甲乙丙</think>abcdefgh'), '[DONE]')]));
        const usage = vi.fn();
        const answer = vi.fn();
        await expect(streamCompletion(provider, apiKey, [{role: 'user', content: '中文词abcdefgh'}], {
            transport,
            onDelta: answer,
            onUsage: usage
        })).resolves.toBe('abcdefgh');
        expect(transport).toHaveBeenCalledTimes(2);
        const [first, second] = transport.mock.calls.map(([request]) => request);
        expect(first.body).toHaveProperty('stream_options', {include_usage: true});
        expect(second.body).toEqual({
            model: provider.model,
            messages: [{role: 'user', content: '中文词abcdefgh'}],
            stream: true
        });
        expect(second.requestId).not.toBe(first.requestId);
        expect(answer).toHaveBeenCalledExactlyOnceWith('abcdefgh');
        expect(usage).toHaveBeenCalledExactlyOnceWith({
            promptTokens: 4,
            completionTokens: 4,
            totalTokens: 8,
            reasoningTokens: 2,
            estimated: true
        });
    });

    it('surfaces a second parameter rejection without a third request', async () => {
        const transport = vi.fn(streamOf(['{"error":{"message":"unsupported field"}}'], 422));
        const onUsage = vi.fn();
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onUsage
        })).rejects.toMatchObject({status: 422});
        expect(transport).toHaveBeenCalledTimes(2);
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('propagates a transport failure from the compatibility retry', async () => {
        const transport = vi.fn<AiStreamTransport>()
            .mockImplementationOnce(streamOf([], 400))
            .mockRejectedValueOnce(new Error('AI_HTTP_NETWORK'));
        const onUsage = vi.fn();
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onUsage
        })).rejects.toMatchObject({code: 'AI_HTTP_NETWORK'});
        expect(transport).toHaveBeenCalledTimes(2);
        expect(onUsage).not.toHaveBeenCalled();
    });

    it.each([
        {cancelled: false, status: 'error', errorSummary: 'network'},
        {cancelled: true, status: 'cancelled', errorSummary: 'cancelled'},
    ])('keeps actual usage for a $status stream without notifying the conversation', async ({
                                                                                                cancelled,
                                                                                                status,
                                                                                                errorSummary
                                                                                            }) => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const controller = new AbortController();
        const {signal} = controller;
        const onUsage = vi.fn();
        const counts = {promptTokens: 42, completionTokens: 7, totalTokens: 49, reasoningTokens: 5, cachedTokens: 11};
        const transport = vi.fn<AiStreamTransport>(async (_request, onEvent) => {
            onEvent({kind: 'status', status: 200});
            onEvent({
                kind: 'chunk', data: frames(delta(`Private excerpt and ${apiKey}.`), JSON.stringify({
                    usage: {
                        prompt_tokens: 42, completion_tokens: 7, total_tokens: 49,
                        completion_tokens_details: {reasoning_tokens: 5}, prompt_tokens_details: {cached_tokens: 11},
                    }
                }))
            });
            if (cancelled) {
                controller.abort(new Error(`Cancelled question: ${messages[1].content}`));
                onEvent({
                    kind: 'chunk',
                    data: frames(JSON.stringify({
                        usage: {
                            prompt_tokens: 8000,
                            completion_tokens: 1,
                            total_tokens: 8001
                        }
                    }))
                });
            } else {
                throw new Error(`AI_HTTP_NETWORK Lost connection with ${apiKey} and ${messages[1].content}`);
            }
        });
        try {
            await expect(observeAiUsage({scene: 'reader_chat', provider, signal}, (onProviderUsage) =>
                streamCompletion(provider, apiKey, messages, {signal, transport, onUsage, onProviderUsage})))
                .rejects.toMatchObject({code: cancelled ? 'AI_HTTP_CANCELLED' : 'AI_HTTP_NETWORK'});
            expect(transport).toHaveBeenCalledOnce();
            expect(onUsage).not.toHaveBeenCalled();
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...counts,
                status,
                errorSummary,
                estimated: false,
                scene: 'reader_chat'
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/test-secret-key|Private excerpt|Scientific document excerpt/);
        } finally {
            record.mockRestore();
        }
    });

    it('ignores late deltas from the rejected transport attempt', async () => {
        let firstAttempt: Parameters<AiStreamTransport>[1] | undefined;
        const transport = vi.fn<AiStreamTransport>()
            .mockImplementationOnce(async (_request, onEvent) => {
                firstAttempt = onEvent;
                onEvent({kind: 'status', status: 400});
                onEvent({kind: 'end'});
            })
            .mockImplementationOnce(async (request, onEvent) => {
                firstAttempt?.({kind: 'status', status: 200});
                firstAttempt?.({kind: 'chunk', data: frames(delta('stale content'))});
                await streamOf([frames(delta('current content'), '[DONE]')])(request, onEvent);
            });
        const answer: string[] = [];
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onDelta: (text) => answer.push(text)
        })).resolves.toBe('current content');
        expect(answer.join('')).toBe('current content');
    });

    it.each([400, 422])('does not retry HTTP %s after streaming has already delivered content', async (status) => {
        const transport = vi.fn<AiStreamTransport>(async (_request, onEvent) => {
            onEvent({kind: 'status', status: 200});
            onEvent({kind: 'chunk', data: frames(delta('started'))});
            onEvent({kind: 'status', status});
            onEvent({kind: 'end'});
        });
        const answer = vi.fn();
        const onUsage = vi.fn();
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onDelta: answer,
            onUsage
        })).rejects.toMatchObject({status});
        expect(transport).toHaveBeenCalledOnce();
        expect(answer).toHaveBeenCalledExactlyOnceWith('started');
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('does not retry a cancelled HTTP parameter rejection', async () => {
        const controller = new AbortController();
        const transport = vi.fn<AiStreamTransport>(async (_request, onEvent) => {
            onEvent({kind: 'status', status: 400});
            controller.abort();
            onEvent({kind: 'end'});
        });
        const onUsage = vi.fn();
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onUsage,
            signal: controller.signal
        })).rejects.toMatchObject({name: 'AbortError'});
        expect(transport).toHaveBeenCalledOnce();
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('stops delivery within a frame if a callback cancels while receiving its reasoning', async () => {
        const controller = new AbortController();
        const transport = streamOf([frames(delta('<think>reasoning</think>answer'), '[DONE]')]);
        const onDelta = vi.fn();
        const onUsage = vi.fn();
        await expect(streamCompletion(provider, apiKey, messages, {
            transport, signal: controller.signal, onReasoning: () => controller.abort(), onDelta, onUsage,
        })).rejects.toMatchObject({name: 'AbortError'});
        expect(onDelta).not.toHaveBeenCalled();
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('keeps both redactors intact across split inline tags and fragmented credentials', async () => {
        const answer: string[] = [];
        const reasoning: string[] = [];
        const transport = streamOf([frames(delta('before test-sec<th'), delta('ink>think test-se'), delta('cret-key</thi'), delta('nk>ret-key after'), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onDelta: (text) => answer.push(text), onReasoning: (text) => reasoning.push(text),
        })).resolves.toBe('before [已隐藏 API Key] after');
        expect(answer.join('')).toBe('before [已隐藏 API Key] after');
        expect(reasoning.join('')).toBe('think [已隐藏 API Key]');
    });

    it('separates reasoning text from the answer', async () => {
        const reasoning: string[] = [];
        const transport = streamOf([frames(
            JSON.stringify({choices: [{delta: {reasoning_content: '先回忆证据'}}]}),
            delta('结论。'), '[DONE]',
        )]);
        await expect(streamCompletion(provider, apiKey, messages, {
            transport,
            onReasoning: (text) => reasoning.push(text)
        }))
            .resolves.toBe('结论。');
        expect(reasoning).toEqual(['先回忆证据']);
    });

    it('explains a thinking-only response instead of reporting an empty answer', async () => {
        const transport = streamOf([frames(JSON.stringify({choices: [{delta: {reasoning_content: '思考'}}]}), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {transport})).rejects.toThrow('只返回了思考内容');
    });

    it('tags an empty stream so the caller can retry without streaming', async () => {
        const transport = streamOf(['{"choices":[{"message":{"content":"not an event stream"}}]}']);
        const error = await streamCompletion(provider, apiKey, messages, {transport}).catch((failure: unknown) => failure);
        expect(error).toMatchObject({code: 'AI_STREAM_EMPTY'});
    });

    it('does not mark a recognized stream with usage and no formal answer as retryable', async () => {
        const transport = vi.fn(streamOf([frames(JSON.stringify({
            choices: [], usage: {prompt_tokens: 12, completion_tokens: 0, total_tokens: 12},
        }), '[DONE]')]));
        const onUsage = vi.fn();
        const error = await streamCompletion(provider, apiKey, messages, {
            transport,
            onUsage
        }).catch((failure: unknown) => failure);
        expect(error).toMatchObject({message: expect.stringContaining('没有返回正式回答')});
        expect(error).not.toHaveProperty('code', 'AI_STREAM_EMPTY');
        expect(transport).toHaveBeenCalledOnce();
        expect(onUsage).not.toHaveBeenCalled();
    });

    it('reports a non-success status and keeps the error body off the message', async () => {
        const transport = streamOf([`{"error":{"message":"${apiKey} private-document-text"}}`], 404);
        const error = await streamCompletion(provider, apiKey, messages, {transport}).catch((failure: unknown) => failure);
        expect(String(error)).toContain('HTTP 404');
        expect(String(error)).not.toContain(apiKey);
        expect(String(error)).not.toContain('private-document-text');
        expect(providerDetail(error)).toContain('private-document-text');
        expect(failureStatus(error)).toBe(404);
    });

    it('hides the credential if a provider echoes it inside streamed text', async () => {
        const transport = streamOf([frames(delta(`leaked ${apiKey}`), '[DONE]')]);
        await expect(streamCompletion(provider, apiKey, messages, {transport})).resolves.toBe('leaked [已隐藏 API Key]');
    });

    it.each(Array.from({length: apiKey.length - 1}, (_, index) => index + 1))(
        'hides keys split at offset %s in both answer and reasoning callbacks', async (split) => {
            const answers: string[] = [];
            const thoughts: string[] = [];
            const transport = streamOf([frames(
                delta(`Answer ${apiKey.slice(0, split)}`),
                JSON.stringify({choices: [{delta: {reasoning_content: `Thought ${apiKey.slice(0, split)}`}}]}),
                delta(`${apiKey.slice(split)}; ${apiKey}`),
                JSON.stringify({choices: [{delta: {reasoning: `${apiKey.slice(split)}; ${apiKey}`}}]}),
                '[DONE]',
            )]);
            const result = await streamCompletion(provider, apiKey, messages, {
                transport, onDelta: (text) => answers.push(text), onReasoning: (text) => thoughts.push(text),
            });
            expect(answers.join('')).toBe('Answer [已隐藏 API Key]; [已隐藏 API Key]');
            expect(thoughts.join('')).toBe('Thought [已隐藏 API Key]; [已隐藏 API Key]');
            expect(result).toBe(answers.join(''));
        },
    );

    it('handles overlapping key prefixes and releases ordinary trailing text after success', async () => {
        const answers: string[] = [];
        const thoughts: string[] = [];
        const transport = streamOf([frames(
            delta('prefix ab'), delta('ab, tail a'),
            JSON.stringify({choices: [{delta: {reasoning_content: 'Reasoning a'}}]}), '[DONE]',
        )]);
        await expect(streamCompletion(provider, 'abab', messages, {
            transport, onDelta: (text) => answers.push(text), onReasoning: (text) => thoughts.push(text),
        })).resolves.toBe('prefix [已隐藏 API Key], tail a');
        expect(answers.join('')).toBe('prefix [已隐藏 API Key], tail a');
        expect(thoughts.join('')).toBe('Reasoning a');
    });

    it.each(['network', 'provider', 'cancel'])('discards pending key prefixes on %s failure', async (kind) => {
        const controller = new AbortController();
        const answers: string[] = [];
        const thoughts: string[] = [];
        const transport: AiStreamTransport = async (_request, onEvent) => {
            onEvent({kind: 'status', status: 200});
            onEvent({
                kind: 'chunk', data: frames(JSON.stringify({
                    choices: [{
                        delta: {
                            content: 'Answer test-secret-', reasoning_content: 'Thought test-secret-',
                        }
                    }]
                }))
            });
            if (kind === 'network') throw new Error('AI_HTTP_NETWORK');
            if (kind === 'cancel') {
                controller.abort();
                // Even a transport that ignores cancellation cannot reveal the suffix.
                onEvent({
                    kind: 'chunk',
                    data: frames(JSON.stringify({choices: [{delta: {content: 'key', reasoning_content: 'key'}}]}))
                });
            } else onEvent({kind: 'chunk', data: frames(JSON.stringify({error: {message: 'Synthetic failure'}}))});
            onEvent({kind: 'end'});
        };
        await expect(streamCompletion(provider, apiKey, messages, {
            signal: controller.signal,
            transport,
            onDelta: (text) => answers.push(text),
            onReasoning: (text) => thoughts.push(text),
        })).rejects.toThrow();
        expect(answers.join('')).toBe('Answer ');
        expect(thoughts.join('')).toBe('Thought ');
    });

    it('rejects an invalid key, model, messages or timeout before dispatching', async () => {
        const transport = vi.fn(streamOf([frames(delta('ok'), '[DONE]')]));
        await expect(streamCompletion(provider, `${apiKey}\n`, messages, {transport})).rejects.toThrow('控制字符');
        await expect(streamCompletion({
            ...provider,
            model: ' '
        }, apiKey, messages, {transport})).rejects.toThrow('模型');
        await expect(streamCompletion(provider, apiKey, messages, {transport, timeoutMs: 999})).rejects.toThrow('超时');
        expect(transport).not.toHaveBeenCalled();
    });
});
