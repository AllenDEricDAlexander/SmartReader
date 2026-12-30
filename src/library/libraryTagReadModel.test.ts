import {expect, it} from 'vitest';
import type {Tag, TagDashboard} from '../tags/tagModels';
import {mergeTagDashboard, mergeTagUsage} from './libraryTagReadModel';
import {paperFixture} from './libraryUiTestUtils';

const time = '2026-12-01T00:00:00Z';
function tag(id: number): Tag {
    return {id, name: String(id), color: 'blue', documentCount: 0, annotationCount: 0, createdAt: time, updatedAt: time};
}

function note(tagIds: number[]) {
    return {
        id: -1, documentKey: 'paper:a', tagIds, createdAt: time, updatedAt: time, page: 1,
        type: 'note' as const, color: 'blue', text: 'A', quote: null, areas: [],
    };
}

it('traverses each annotation list once, independently of tag count, without multiplying duplicate links', () => {
    let reads = 0;
    const papers = Array.from({length: 20}, (_, id) => ({
        ...paperFixture(String(id)), tagIds: [1, 1, 2],
        get annotations() { reads++; return [note([1, 1, 3]), note([1, 999])]; },
    }));
    const tags = Array.from({length: 100}, (_, index) => tag(index + 1));
    const result = mergeTagUsage(tags, papers);
    expect(reads).toBe(20);
    expect(result).toHaveLength(100);
    expect(result.slice(0, 4).map(row => [row.documentCount, row.annotationCount]))
        .toEqual([[20, 40], [20, 0], [0, 20], [0, 0]]);
    expect(tags[0].annotationCount).toBe(0);
});

it('merges native counts, details and newer timestamps, replacing obsolete managed dashboard rows', () => {
    const native = {...tag(1), documentCount: 1};
    const row = {...native, description: '保留描述', recentUsedAt: time, usageCount: 1};
    const document = {
        documentKey: 'desktop:/a', displayName: 'a', path: '/a', missing: false, pageCount: 2,
        lastOpenedAt: time, relationCount: 1,
    };
    const base: TagDashboard = {
        overview: {totalTags: 1, activeTags: 1, totalUsage: 1, orphanTags: 0},
        tags: [row], recommendations: [],
        details: [{
            tag: row, activities: [], documents: [document, {...document, documentKey: 'paper:stale'}],
            folderDistribution: [{folder: '/', count: 1, percent: 100, color: 'blue'}],
        }],
    };
    const paper = {...paperFixture('a'), tagIds: [1, 1], annotations: [note([1, 2, 2]), note([2])]};
    const result = mergeTagDashboard(base, [native, tag(2), tag(3)], [paper]);
    expect(result.tags[0]).toMatchObject({usageCount: 3, recentUsedAt: time, description: '保留描述'});
    expect(result.tags[1]).toMatchObject({usageCount: 2, recentUsedAt: paper.updatedAt});
    expect(result.details[0].documents.map(record => [record.documentKey, record.relationCount]))
        .toEqual([['desktop:/a', 1], ['paper:a', 2]]);
    expect(result.details[0].folderDistribution.map(entry => entry.percent)).toEqual([50, 50]);
    expect(result.overview).toEqual({totalTags: 3, activeTags: 2, orphanTags: 1, totalUsage: 5});
    expect(result.recommendations.map(entry => entry.tagIds)).toEqual([[3], [2]]);
});
