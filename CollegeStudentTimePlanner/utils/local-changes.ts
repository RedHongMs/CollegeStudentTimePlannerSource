export type LocalDataCategory = 'records' | 'appearance' | 'profile' | 'preferences'
export interface LocalDataChange { category: LocalDataCategory; userId?: string }
const listeners = new Set<(change: LocalDataChange) => void>()
let revision = 0
let blockedReason = ''
export function blockLocalWrites(reason: string): void { blockedReason = reason }
export function allowLocalWrites(): void { blockedReason = '' }
export function ensureLocalWritesAllowed(): void { if (blockedReason) throw new Error(blockedReason) }
export function localChangeRevision(): number { return revision }

// This only announces successful device-local writes; it never starts login or network requests.
export function notifyLocalChange(category: LocalDataCategory, userId?: string): void {
  revision++
  const change: LocalDataChange = { category, ...(userId ? { userId } : {}) }
  listeners.forEach(listener => { try { listener(change) } catch { /* Local writes stay successful when a consumer fails. */ } })
}

export function subscribeLocalChanges(listener: (change: LocalDataChange) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
