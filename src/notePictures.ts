// Pictures in notes. The note's Markdown has `![Figure 2](note-image:…)`; the file is kept by the app and, once the
// note is saved, by Zotero.

import { api } from './api'

export const NOTE_PICTURE = /!\[([^\]\n]*)\]\(note-image:([0-9a-f]{32}|[A-Z0-9]{8})\)/
const EVERY = new RegExp(NOTE_PICTURE.source, 'g')

const urls = new Map<string, Promise<string>>()
export function notePicture(id: string): Promise<string> {
  let url = urls.get(id)
  if (!url) {
    url = api.notePicture(id)
    urls.set(id, url)
    // It may come with the next try: Zotero could not be reached.
    url.catch(() => urls.delete(id))
  }
  return url
}

/** The text with its pictures named only. */
export const withoutPictures = (markdown: string, as = '[$1]') => markdown.replace(EVERY, as)

/** The text with its pictures in it, for a file of its own. */
export async function withPictures(markdown: string): Promise<string> {
  const ids = [...new Set(Array.from(markdown.matchAll(EVERY), m => m[2]!))]
  const found = new Map(await Promise.all(ids.map(async id => [id, await notePicture(id).catch(() => null)] as const)))
  return markdown.replace(EVERY, (_, alt: string, id: string) => {
    const url = found.get(id)
    return url ? `![${alt}](${url})` : `[${alt}]`
  })
}

const LONGEST = 1600
const HEAVY = 1_500_000

/** Keeps a picture for a note, no larger than one is looked at, and returns its Markdown. */
export async function keepPicture(picture: Blob, name: string): Promise<string> {
  const from = URL.createObjectURL(picture)
  try {
    const img = new Image()
    img.src = from
    await img.decode()
    const scale = Math.min(1, LONGEST / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no canvas')
    ctx.imageSmoothingQuality = 'high'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    let url = canvas.toDataURL('image/png')
    // Photographs.
    if (url.length > HEAVY) url = canvas.toDataURL('image/jpeg', 0.9)
    const id = await api.notePictureAdd(url)
    urls.set(id, Promise.resolve(url))
    return `![${name}](note-image:${id})`
  } finally {
    URL.revokeObjectURL(from)
  }
}
