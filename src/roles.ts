// What a mark is for: what the paper comes down to, what is hard to believe in it, what can be used, and what it gave
// an idea for. The role is a tag of the annotation, so Zotero keeps and shows it too; its colour goes with it.

import type { Annotation } from './api'

export const ROLES = ['Key', 'Doubt', 'Use', 'Idea'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_COLOR: Record<Role, string> = { Key: '#ffd400', Doubt: '#ff6666', Use: '#5fb236', Idea: '#2ea8e5' }
/** What each stands for, as its tooltip says it. */
export const ROLE_HINT: Record<Role, string> = {
  Key: 'Key: what this paper comes down to',
  Doubt: 'Doubt: hard to believe, or unclear',
  Use: 'Use: something for your own work',
  Idea: 'Idea: it made you think of something',
}
/** Marks of these roles say little later without the reason, so it is asked for. */
export const asksWhy = (role: Role | null): role is 'Doubt' | 'Idea' => role === 'Doubt' || role === 'Idea'

const isRole = (tag: string): tag is Role => (ROLES as readonly string[]).includes(tag)
export const roleOf = (a: Pick<Annotation, 'tags'>): Role | null => a.tags.find(isRole) ?? null
/** The tags with `role` in place of the one they had. */
export const withRole = (tags: string[], role: Role | null): string[] => [...(role ? [role] : []), ...tags.filter(t => !isRole(t))]
export const plainTags = (tags: string[]): string[] => tags.filter(t => !isRole(t))
/** What changes when a mark gets `role`, or loses the one it has. */
export const rolePatch = (a: Pick<Annotation, 'tags'>, role: Role | null): { tags: string[]; color?: string } => ({
  tags: withRole(a.tags, role),
  ...(role ? { color: ROLE_COLOR[role] } : {}),
})
