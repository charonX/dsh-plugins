import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'

/** One read-only Session log view leased from the host session-query service. */
export interface SessionObservationPort {
  readonly events: readonly SessionEvent[]
  [Symbol.dispose]?: () => void
}

/** The host surface this plugin reads Session logs through. */
export interface SessionQueryReadPort {
  observeSession?(id: SessionId, options?: { readonly projectionMode?: 'all' | 'none' }): Promise<SessionObservationPort>
}

/**
 * Read one Session's full event log through the host, live or persisted.
 * @param sessionQuery - the host session-query port; absent hosts read nothing.
 * @param sessionId - the Session whose log is wanted.
 * @returns an independently owned copy of the log, or undefined when the host cannot read it.
 */
export async function readSessionEventsReadOnly(
  sessionQuery: SessionQueryReadPort | undefined,
  sessionId: SessionId,
): Promise<readonly SessionEvent[] | undefined> {
  if (sessionQuery?.observeSession === undefined) return undefined
  try {
    const observation = await sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
    try {
      return [...observation.events]
    } finally {
      observation[Symbol.dispose]?.()
    }
  } catch {
    return undefined
  }
}
