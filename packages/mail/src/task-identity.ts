import type { Task } from '@free-lzj/dsh-decision'

/** A UID belongs to one mailbox generation; the prefix makes old keys unambiguous. */
export function mailKeyOf(payload: {
  readonly accountId: string
  readonly folder: string
  readonly uid: number
  readonly uidValidity: number | 'unknown'
}): string {
  const generation = typeof payload.uidValidity === 'number' && Number.isSafeInteger(payload.uidValidity) && payload.uidValidity > 0
    ? String(payload.uidValidity)
    : 'unknown'
  return `mail:v2:${payload.accountId}:${payload.folder}:${generation}:${String(payload.uid)}`
}

/** Upgrade saved mail identities without changing task ids, status or node history. */
export function migrateMailTaskIdentity(task: Task): Task {
  if (task.connector !== 'mail') return task
  const raw = task.event.payload
  const payload = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const parts = task.key.split(':')
  const current = parts[0] === 'mail' && parts[1] === 'v2'
  const accountId = typeof payload['accountId'] === 'string' ? payload['accountId'] : parts[current ? 2 : 1]
  const folder = typeof payload['folder'] === 'string' ? payload['folder'] : parts.slice(current ? 3 : 2, current ? -2 : -1).join(':')
  const uid = typeof payload['uid'] === 'number' ? payload['uid'] : Number(parts.at(-1))
  if (!accountId || !folder || !Number.isSafeInteger(uid) || uid <= 0 || parts[0] !== 'mail') {
    throw new Error(`Cannot recover mail identity for task ${task.id}`)
  }
  const uidValidity = typeof payload['uidValidity'] === 'number'
    ? payload['uidValidity']
    : current ? Number(parts.at(-2)) : 'unknown'
  const key = mailKeyOf({ accountId, folder, uid, uidValidity })
  if (task.key === key && task.eventKey === key && task.event.dedupeKey === key) return task
  return { ...task, key, eventKey: key, event: { ...task.event, dedupeKey: key } }
}
