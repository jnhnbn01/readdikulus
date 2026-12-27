import { lazy } from 'react'
import { loadPdfViewer } from './loadPdfViewer'

export const RoadmapView = lazy(() => import('./Roadmap').then(m => ({ default: m.RoadmapView })))
export const PdfViewer = lazy(() => loadPdfViewer().then(m => ({ default: m.PdfViewer })))
