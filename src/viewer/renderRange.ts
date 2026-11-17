export type VisiblePagesRange = {
  startPage: number;
  endPage: number;
  numPages: number;
};

export type RenderRangeOptions = {
  /** Pages kept rendered behind the viewport. */
  pagesBehind?: number;
  /** Pages rendered ahead of the viewport, where scrolling usually goes. */
  pagesAhead?: number;
};

/**
 * Default mounted page window. The window follows the latest visible range,
 * biased toward the usual reading direction. Mounted pages are cheap: only the
 * pages right around the viewport get full-resolution canvases (and text
 * layers); the rest of this window shows small preview bitmaps that the viewer
 * pre-renders in scroll-direction order, so fast scrolling never lands on a
 * blank page. See the tier constants in the @react-pdf-viewer/core patch.
 * This does not control the PDF byte cache, Blob URL cache, or every internal
 * PDF.js decoded resource.
 */
const defaultPagesBehind = 8;
const defaultPagesAhead = 16;

/**
 * Builds the `setRenderRange` callback for the viewer. Returned bounds may fall
 * outside the document; the viewer clamps them to the real page count.
 */
export function createRenderRange({
  pagesBehind = defaultPagesBehind,
  pagesAhead = defaultPagesAhead,
}: RenderRangeOptions = {}) {
  return (range: VisiblePagesRange): { startPage: number; endPage: number } => ({
    startPage: range.startPage - pagesBehind,
    endPage: range.endPage + pagesAhead,
  });
}
