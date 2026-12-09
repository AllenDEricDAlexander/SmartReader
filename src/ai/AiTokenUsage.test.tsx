import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {TokenUsage} from './AiTokenUsage';

describe('TokenUsage', () => {
    it('retains zero counts and omits details that the provider did not report', () => {
        render(<TokenUsage usage={{promptTokens: 0, completionTokens: 0, totalTokens: 0}}/>);
        const usage = screen.getByRole('group', {name: '输入 0 Token · 输出 0 Token · 合计 0 Token'});
        expect(usage).toHaveTextContent(/输入 0.*输出 0.*合计 0/);
        expect(usage).toHaveAttribute('title', '输入 0 Token · 输出 0 Token · 合计 0 Token');
    });

    it('compacts thousands and millions while preserving readable estimates and breakdowns', () => {
        render(<TokenUsage compact usage={{
            promptTokens: 1246800,
            completionTokens: 1200,
            totalTokens: 1248000,
            reasoningTokens: 100,
            cachedTokens: 0,
            estimated: true,
        }}/>);
        const usage = screen.getByRole('group', {name: /估算值 · 输入 ~1,246,800 Token/});
        expect(usage).toHaveTextContent(/输入 ~1.2m.*输出 ~1.2k.*合计 ~1.2m/);
        expect(usage).toHaveAttribute('title',
            '估算值 · 输入 ~1,246,800 Token · 输出 ~1,200 Token · 合计 ~1,248,000 Token · 思考 ~100 Token · 缓存命中 ~0 Token');
    });
});
