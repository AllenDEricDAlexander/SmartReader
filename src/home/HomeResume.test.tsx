import {act, fireEvent, render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {paperFixture} from '../library/libraryUiTestUtils';
import type {PersistedDocument} from '../persistence/persistenceApi';
import {findResumeDocument, HomeResume} from './HomeResume';

const recent: PersistedDocument = {
    documentKey: 'desktop:/papers/study.pdf', displayName: 'study.pdf', path: '/papers/study.pdf',
    lastOpenedAt: '2026-11-01T08:00:00Z', lastPage: 17, pageCount: 40, progress: 0.425,
    missing: false, fileSize: 2048, modifiedAt: null, tagIds: [],
};

describe('首页继续阅读', () => {
    it('uses reading time across time zones and skips unread imports, completed or unavailable records', () => {
        const unavailable = [
            {...recent, lastOpenedAt: null},
            {...recent, lastOpenedAt: 'bad date'},
            {...recent, missing: true},
            {...recent, documentKey: 'browser:study.pdf', path: null},
            {...recent, lastPage: 40},
            {...recent, lastPage: 0},
            {...recent, pageCount: null, progress: 1},
        ];
        expect(findResumeDocument(unavailable, new Map())).toBeUndefined();
        const earlier = {...recent, lastOpenedAt: '2026-11-01T09:00:00+08:00'};
        expect(findResumeDocument([...unavailable, earlier, recent], new Map())).toBe(recent);
    });

    it('drops a hidden or locked managed document even if an old recent record remains', () => {
        const paper = paperFixture();
        const record = {...recent, documentKey: 'paper:' + paper.id, path: null};
        expect(findResumeDocument([record], new Map([[record.documentKey, paper]]))).toBe(record);
        expect(findResumeDocument([record], new Map())).toBeUndefined();
        expect(findResumeDocument([record], new Map([[record.documentKey, {...paper, recentHidden: true}]]))).toBeUndefined();
    });

    it('resumes once from the displayed page and re-enables the button once the attempt ends', async () => {
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        const onOpen = vi.fn().mockReturnValueOnce(pending);
        render(<HomeResume document={recent} onOpen={onOpen}/>);
        const button = screen.getByRole('button', {name: '继续阅读 study.pdf，第 17 / 40 页'});
        expect(button).toHaveTextContent('43%');
        fireEvent.click(button);
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(onOpen).toHaveBeenCalledExactlyOnceWith(recent);
        await act(async () => finish());
        expect(button).toBeEnabled();
        await act(async () => { fireEvent.click(button); });
        expect(onOpen).toHaveBeenCalledTimes(2);
    });

    it('uses a real title and omits a fabricated percentage when page count is unavailable', () => {
        const paper = paperFixture('a', '研究方法');
        render(<HomeResume document={{...recent, documentKey: 'paper:a', path: null, pageCount: null}} paper={paper}
                            onOpen={vi.fn()}/>);
        const button = screen.getByRole('button', {name: '继续阅读 研究方法，第 17 页'});
        expect(button).toHaveTextContent('认知期刊');
        expect(button).not.toHaveTextContent('%');
    });
});
