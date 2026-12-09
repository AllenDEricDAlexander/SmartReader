import type {PDFPageProxy} from 'pdfjs-dist';

export async function readPdfPageText(page: Pick<PDFPageProxy, 'getTextContent'>): Promise<string> {
    const content = await page.getTextContent();
    return content.items
        .map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : ''))
        .join('')
        .replace(/\u0000/g, '')
        .replace(/[^\S\n]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
