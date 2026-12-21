# Offline book PDF

`createBookPdf(book, signal?)` consumes the already sanitized `RenderedBook` and
returns PDF bytes. Saving the file is the caller's responsibility. Import this
module dynamically from the export action so that it does not affect startup.

The implementation bundles the pinned Typst WebAssembly compiler, the existing
Noto Sans SC font and local code/math fonts. It needs no CLI, system fonts,
remote service, package download or native process. A disposable module Worker
loads only Vite asset URLs, compiles the PDF, transfers the result and terminates.
Aborting the signal terminates the worker, including synchronous compilation.
This works with the production Tauri `tauri://localhost` asset scheme.

The HTML converter emits a closed vocabulary of Typst constructors. User text,
code, titles, TeX fallbacks and links are quoted string data. User-supplied Typst
is never evaluated. The compiler's filesystem is a dummy resolver with only the
explicitly mapped in-memory document assets; its package resolver rejects every
request. Raster images and sanitized SVG are taken only from data URLs. External
SVG references, scripts and imports are removed, and `foreignObject` is rejected.

The generated book includes a cover, printable page numbers, a linked contents
page, normalized chapter/heading bookmarks, internal and external links, nested
lists, quotes, repeated table headers, flowing tables, code blocks, captions and
images. An opening H1 that repeats its chapter title after normalizing common
chapter numbering is omitted, while its link destination and later author
headings remain. Shiki's light-theme token colors are retained. Wide code wraps at glyph
boundaries without inserting hidden characters into the text layer.

Common KaTeX MathML becomes native math, using a local OpenType math font:
fractions, roots, scripts, Greek letters, sums, integrals and matrices. Supported
display math is constrained to the text width; a formula that would need
unreadable scaling retains its wrapped TeX instead. Unknown MathML constructs retain
the complete original TeX; the converter does not guess at their meaning.

Run `bun run test -- src/manuscripts/pdf/typstBook.test.ts`. These tests execute
the real bundled WASM compiler and inspect the resulting PDF using PDF.js. They
check Chinese extraction, page and chapter order, links, bookmark nesting, table
and code continuations, printed bounds, colors, math and fallback behavior. Set
`BOOK_PDF_EVIDENCE_DIR` to an existing fixture evidence directory to also write
PDFs, a PDF.js report and a `pdftotext` extraction (requires Poppler for that
optional evidence mode).
