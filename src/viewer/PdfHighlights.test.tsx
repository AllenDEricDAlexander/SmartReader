import {render, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import type {ReaderAnnotation} from '../annotations/annotationModels';
import {PdfHighlights} from './PdfHighlights';

const line = {pageIndex: 0, top: 50, left: 5, height: 2, width: 40};
const annotation: ReaderAnnotation = {
    documentKey: 'paper:a', id: -10, type: 'note', quote: '跨页摘录', text: '要复习', color: '#facc15',
    page: 1, areas: [line, {...line, pageIndex: 1}], createdAt: '', updatedAt: '',
};

describe('PDF highlight layers', () => {
    it('restores removed layers after a PDF.js page reset and cleans up replacements', async () => {
        const first = document.createElement('div');
        const second = document.createElement('div');
        const pages = new Map([[1, first], [2, second]]);
        const {rerender, unmount} = render(<PdfHighlights pages={pages} annotations={[annotation]} selectedId={-10}/>);
        for (const page of [first, second]) {
            expect(page.querySelectorAll('[data-annotation-id="-10"][data-selected="true"]')).toHaveLength(1);
        }
        first.replaceChildren(document.createElement('canvas'));
        await waitFor(() => expect(first.querySelectorAll('.reader-highlight-note')).toHaveLength(1));
        const replaced = document.createElement('div');
        rerender(<PdfHighlights pages={new Map([[1, replaced]])} annotations={[annotation]}/>);
        expect(first.querySelector('canvas')).not.toBeNull();
        expect(first.querySelector('.reader-highlight-layer')).toBeNull();
        expect(second.childNodes).toHaveLength(0);
        expect(replaced.querySelectorAll('.reader-highlight-note')).toHaveLength(1);
        unmount();
        expect(replaced.childNodes).toHaveLength(0);
    });
});
