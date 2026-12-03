/**
 * Cross-surface request to open one ticket.
 *
 * The owner conversation lives in its own shell surface, so the "back to
 * ticket" action must reach the board panel without a shared parent. A tiny
 * module-level mailbox keeps that coupling explicit and one-way.
 */
type Listener = (ticketId: string) => void

const listeners = new Set<Listener>()
let pending: string | undefined

/** Ask the board to open a ticket; ignored when the board is not mounted. */
export function requestOpenTicket(ticketId: string): void {
  pending = ticketId
  for (const listener of listeners) listener(ticketId)
}

/** Take the last request made before the board subscribed. */
export function consumePendingTicket(): string | undefined {
  const value = pending
  pending = undefined
  return value
}

export function subscribeOpenTicket(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
