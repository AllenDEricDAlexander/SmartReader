import type {Paper} from '../library/libraryModels';
import {normalizeSearchText} from '../library/librarySearch';

// Read only the current, unlocked view. Return the matching field so a file with
// an opaque name can explain why it appeared in either workspace.
export function fileMetadataMatch(paper: Paper | undefined, query: string): string | undefined {
    if (!paper || !query.trim()) return;
    const needle = normalizeSearchText(query).toLowerCase();
    if (!needle) return;
    const {title, authors, journal, doi, year, keywords} = paper.metadata;
    return [title, ...authors, journal, doi, year, ...keywords].find(
        field => normalizeSearchText(field).toLowerCase().includes(needle),
    );
}
