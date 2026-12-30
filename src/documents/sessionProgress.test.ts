import {expect, it} from 'vitest';
import {
    addDocumentSession, createEmptyDocumentState, markSessionError, updateSessionProgress,
} from './documentSessionStore';

it('reuses state for unchanged progress, but recovers errors and persists zoom-only changes', () => {
    const state = addDocumentSession(createEmptyDocumentState(), {kind: 'library', paperId: 'a', name: 'A'});
    const {id} = state.sessions[0];
    const position = {page: 3, totalPages: 12, zoom: 1.25};
    const ready = updateSessionProgress(state, id, position);
    expect(updateSessionProgress(ready, id, position)).toBe(ready);
    expect(updateSessionProgress(ready, 'closed', position)).toBe(ready);
    const zoomed = updateSessionProgress(ready, id, {...position, zoom: 2});
    expect(zoomed.sessions[0]).toMatchObject({zoom: 2, page: 3, progress: 0.25});
    expect(ready.sessions[0].zoom).toBe(1.25);
    const failed = markSessionError(ready, id, 'unavailable');
    expect(updateSessionProgress(failed, id, position).sessions[0]).toMatchObject({status: 'ready', errorMessage: null});
});
