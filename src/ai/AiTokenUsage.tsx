import {ArrowDown, ArrowUp} from 'lucide-react';
import type {AiTokenUsage} from './openAiClient';
import './aiMessageMeta.css';

const compactNumbers = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1});
const exactNumbers = new Intl.NumberFormat('zh-CN');

export function formatTokenCount(count: number): string {
    return compactNumbers.format(count).toLowerCase();
}

export function TokenUsage({usage, compact = false}: { usage: AiTokenUsage; compact?: boolean }) {
    const prefix = usage.estimated ? '~' : '';
    const short = (amount: number) => prefix + formatTokenCount(amount);
    const exact = (amount: number) => prefix + exactNumbers.format(amount);
    const details = [
        `输入 ${exact(usage.promptTokens)} Token`,
        `输出 ${exact(usage.completionTokens)} Token`,
        `合计 ${exact(usage.totalTokens)} Token`,
        ...(usage.reasoningTokens !== undefined ? [`思考 ${exact(usage.reasoningTokens)} Token`] : []),
        ...(usage.cachedTokens !== undefined ? [`缓存命中 ${exact(usage.cachedTokens)} Token`] : []),
    ].join(' · ');
    const description = usage.estimated ? `估算值 · ${details}` : details;

    return (
        <span className={`ai-token-usage${compact ? ' ai-token-usage-compact' : ''}`} role="group"
              aria-label={description} title={description}>
      <span><ArrowUp size={12} aria-hidden="true"/>输入 <b>{short(usage.promptTokens)}</b></span>
      <span><ArrowDown size={12} aria-hidden="true"/>输出 <b>{short(usage.completionTokens)}</b></span>
      <span>合计 <b>{short(usage.totalTokens)}</b></span>
    </span>
    );
}
