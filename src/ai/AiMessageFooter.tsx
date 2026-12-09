import {Check, Copy} from 'lucide-react';
import {useEffect, useState} from 'react';
import {TokenUsage} from './AiTokenUsage';
import type {AiTokenUsage} from './openAiClient';
import './aiMessageMeta.css';

type AiMessageFooterProps = {
    text?: string;
    usage?: AiTokenUsage;
    streaming?: boolean;
    compact?: boolean;
};

export function AiMessageFooter({text, usage, streaming = false, compact = false}: AiMessageFooterProps) {
    const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');

    useEffect(() => {
        if (copyState !== 'copied' && copyState !== 'error') return;
        const timeout = window.setTimeout(() => setCopyState('idle'), 2400);
        return () => window.clearTimeout(timeout);
    }, [copyState]);

    async function copy() {
        if (!text || copyState === 'copying') return;
        setCopyState('copying');
        try {
            await navigator.clipboard.writeText(text);
            setCopyState('copied');
        } catch {
            setCopyState('error');
        }
    }

    const canCopy = Boolean(!streaming && text?.trim());
    if (!canCopy && !usage) return null;
    const copyLabel = {idle: '复制回答', copying: '正在复制…', copied: '已复制', error: '复制失败，重试'}[copyState];

    return (
        <div className="ai-message-footer">
            {canCopy ? (
                <>
                    <button type="button" className="ai-message-copy" disabled={copyState === 'copying'}
                            onClick={() => void copy()}>
                        {copyState === 'copied' ? <Check size={13} aria-hidden="true"/> :
                            <Copy size={13} aria-hidden="true"/>}
                        {copyLabel}
                    </button>
                    <span aria-live="polite" className="ai-message-announcement">
            {copyState === 'copied' ? '回答已复制到剪贴板。' : copyState === 'error' ? '无法写入剪贴板，请重试。' : ''}
          </span>
                </>
            ) : null}
            {usage ? <TokenUsage usage={usage} compact={compact}/> : null}
        </div>
    );
}
