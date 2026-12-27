export const loadPdfViewer = () => import('./PdfViewer')

export const warmPaperPdf = (docId: string) =>
  Promise.all([import('./pdfOpen'), loadPdfViewer()])
    .then(([m]) => m.warmPdf(docId))
    .catch(() => {})
