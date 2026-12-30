import {renderHook} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {ViewerController} from '../viewer/viewerController';
import {useLinkedPages} from './useLinkedPages';

function setup() {
    const primary = new ViewerController();
    const reference = new ViewerController();
    const jumpMain = vi.spyOn(primary, 'jumpToPage');
    const jumpPeer = vi.spyOn(reference, 'jumpToPage');
    const {rerender, result} = renderHook(({left, right, offset, ready}: {
        left: number; right: number; offset: number | null; ready: boolean;
    }) => useLinkedPages(
        {controller: primary, page: left, pageCount: 15, ready: true},
        {controller: reference, page: right, pageCount: 10, ready},
        offset,
    ), {initialProps: {left: 1, right: 4, offset: 3 as number | null, ready: true}});
    return {
        jumpMain, jumpPeer, result,
        progress: (left: number, right: number, offset: number | null = 3, ready = true) =>
            rerender({left, right, offset, ready}),
    };
}

it('links either source at the selected offset without feeding a clamped result back to the source', () => {
    const {jumpMain, jumpPeer, progress} = setup();
    progress(4, 4);
    progress(4, 7);
    progress(9, 7);
    progress(9, 10);
    expect(jumpPeer.mock.calls).toEqual([[7], [10]]);
    expect(jumpMain).not.toHaveBeenCalled();
    progress(9, 2);
    progress(1, 2);
    expect(jumpMain.mock.calls).toEqual([[1]]);
    expect(jumpPeer).toHaveBeenCalledTimes(2);
});

it('coalesces fast scrolls and never rewinds the leading pane on a late page report', () => {
    const {jumpMain, jumpPeer, progress} = setup();
    progress(4, 4);
    progress(5, 4);
    progress(7, 4);
    expect(jumpPeer.mock.calls).toEqual([[7]]);
    progress(7, 7);
    progress(7, 10);
    expect(jumpPeer.mock.calls).toEqual([[7], [10]]);
    expect(jumpMain).not.toHaveBeenCalled();
});

it('accepts an intervening manual jump in the other pane and forgets pending work on unlink or reload', () => {
    const {jumpMain, jumpPeer, progress, result} = setup();
    progress(4, 4);
    progress(4, 9);
    expect(jumpMain.mock.calls).toEqual([[6]]);
    progress(6, 9, null);
    progress(6, 1, null);
    progress(6, 1, -5);
    progress(7, 1, -5);
    expect(jumpPeer.mock.calls).toEqual([[7], [2]]);
    progress(7, 1, -5, false);
    expect(result.current).toBe(false);
    progress(7, 3, -5);
    expect(result.current).toBe(true);
    expect(jumpMain).toHaveBeenCalledTimes(1);
    progress(7, 4, -5);
    expect(jumpMain).toHaveBeenLastCalledWith(9);
});
