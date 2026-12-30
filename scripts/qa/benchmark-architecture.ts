/** Offline lexical-index benchmark. Optional argument: a trusted local checkout
 * containing the previous implementation. No timing value is a pass criterion. */
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {emptyMetadata, type Paper} from '../../src/library/libraryModels';
import {LibrarySearchIndex} from '../../src/library/librarySearch';
import {paperFixture} from '../../src/library/libraryUiTestUtils';

type ReferenceIndex = Pick<LibrarySearchIndex, 'rebuild' | 'search'>;
const checkout = process.argv[2];
const Reference: new () => ReferenceIndex = checkout
    ? (await import(pathToFileURL(resolve(checkout, 'src/library/librarySearch.ts')).href)).LibrarySearchIndex
    : LibrarySearchIndex;

const paperCount = 50;
const pageCount = 20;
const warmups = 3;
const rounds = 11;
const paragraph = 'Method and observations. This study explores visual attention and the role of working memory. '
    + 'Samples were grouped by focus condition and measured independently. 视觉注意力与工作记忆 认知 测量 结果 观察 研究 设计 对照实验。';
const papers: Paper[] = Array.from({length: paperCount}, (_, i) => ({
    ...paperFixture('p' + String(i).padStart(3, '0')),
    fileName: 'note' + i + '.pdf',
    metadata: {
        ...emptyMetadata('实验记录 ' + i), authors: ['A. Tester', 'B. Example'],
        journal: 'Journal of Local Testing', keywords: ['visual attention', '工作记忆'], year: '2026',
    },
    pageCount,
    pages: Array.from({length: pageCount}, (_, j) => ({
        page: j + 1, text: paragraph + ' Section ' + i + ' ' + j + ' ' + paragraph,
    })),
}));

type Pair = [number[], number[]];
const samples = new Map<string, Pair>();

// Alternate which implementation goes first. Check parity outside the timed
// region, including page order, scores and snippets from the top-12 query.
function measure<T>(name: string, round: number, reference: () => T, current: () => T, repeat = 1) {
    const times: Pair = samples.get(name) ?? [[], []];
    const values: T[] = [];
    const tasks = [reference, current];
    for (const side of round % 2 ? [1, 0] : [0, 1]) {
        const task = tasks[side];
        const start = performance.now();
        let value = task();
        for (let i = 1; i < repeat; i++) value = task();
        const elapsed = (performance.now() - start) / repeat;
        if (round >= 0) times[side].push(elapsed);
        values[side] = value;
    }
    samples.set(name, times);
    assert.deepEqual(values[0], values[1]);
}

for (let round = -warmups; round < rounds; round++) {
    const before = new Reference();
    const after = new LibrarySearchIndex();
    measure('fullRebuild', round, () => before.rebuild(papers), () => after.rebuild(papers));

    const offset = (round + paperCount) % paperCount;
    const paper = papers[offset];
    const renamed = {...paper, metadata: {...paper.metadata, title: '特定词 ' + round}};
    papers[offset] = renamed;
    measure('oneTitle', round, () => before.rebuild(papers),
        () => after.update({upsert: [{paper: renamed, bodyChanged: false}]}));
    assert.deepEqual(after.search('特定词'), before.search('特定词'));

    const token = 'uniqueitem' + (round + 100);
    const edited = {...renamed, pages: renamed.pages.map(page => ({...page, text: page.text + ' ' + token}))};
    papers[offset] = edited;
    measure('oneBody', round, () => before.rebuild(papers), () => after.update({upsert: [{paper: edited}]}));
    const matches = after.search(token);
    assert.equal(matches.length, pageCount);
    assert.deepEqual(matches, before.search(token));
    measure('commonTop12', round, () => before.search('visual attention', {limit: 12}),
        () => after.search('visual attention', {limit: 12}), 5);
}

function median(values: number[]) {
    assert.equal(values.length, rounds);
    return Number(values.sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(3));
}
console.log(JSON.stringify({
    reference: checkout ? 'prior checkout, full rebuild' : 'current checkout, full rebuild',
    unit: 'median ms', paperCount, pageCount, warmups, rounds,
    timings: Object.fromEntries([...samples].map(([name, [baseline, current]]) =>
        [name, {reference: median(baseline), current: median(current)}])),
}, null, 2));
