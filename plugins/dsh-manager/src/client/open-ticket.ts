type Listener = (ticketId: string) => void

const OWNER_SESSION_PREFIX = 'dsh-manager-owner-'

export function ticketIdOfOwnerSession(sessionId: string): string | undefined {
  if (!sessionId.startsWith(OWNER_SESSION_PREFIX)) return undefined
  const ticketId = sessionId.slice(OWNER_SESSION_PREFIX.length)
  return ticketId === '' ? undefined : ticketId
}

const listeners = new Set<Listener>()
let pending: string | undefined

export function requestOpenTicket(ticketId: string): void {
  pending = ticketId
  for (const listener of listeners) listener(ticketId)
}

export function consumePendingTicket(): string | undefined {
  const value = pending
  pending = undefined
  return value
}

export function subscribeOpenTicket(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
