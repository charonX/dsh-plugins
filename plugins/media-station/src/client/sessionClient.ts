import type { Context } from '@deepseek-ai/cordis'
import type { ISessions, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    mediaStation: unknown
  }
}

export interface MediaStationSessionClient {
  readonly retainSession: (sessionId: string) => SessionReference
  readonly createSession: (cwd: string) => Promise<string>
  readonly openInMain: (sessionId: string) => void
  readonly fillDraft: (reference: SessionReference, text: string) => Promise<void>
  readonly fillAndSubmitDraft: (reference: SessionReference, text: string) => Promise<'submitted' | 'held'>
}

export function createMediaStationSessionClient(ctx: Context): MediaStationSessionClient {
  const sessions: ISessions = ctx.sessions
  return {
    retainSession: sessionId => sessions.retain(sessionId as SessionId, {
      source: 'mediaStation',
      facets: { conversation: true },
    }),
    createSession: async (cwd) => {
      const workspaces = ctx.get('workspaces') as IWorkspaces | undefined
      const workspace = workspaces?.list.getSnapshot().items.find(item => item.path === cwd)
      const sessionId = crypto.randomUUID() as SessionId
      return await sessions.create({
        ...(workspace === undefined ? { cwd } : { workspaceId: workspace.workspaceId }),
        sessionId,
      })
    },
    openInMain: (sessionId) => {
      const uiWorkspace = ctx.get('uiWorkspace') as { openSession?: (id: SessionId) => void } | undefined
      uiWorkspace?.openSession?.(sessionId as SessionId)
    },
    fillDraft: async (reference, text) => {
      await reference.ready
      const scope = sessions.scope(reference.sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) return
      const input = conversation.input.for(scope)
      const existing = input.state.getSnapshot().draft.trim()
      input.setDraft(existing === '' ? text : `${text}\n\n${existing}`)
      input.focus()
    },
    fillAndSubmitDraft: async (reference, text) => {
      await reference.ready
      const scope = sessions.scope(reference.sessionId)
      const conversation = scope?.get('conversation')
      if (scope === undefined || conversation === undefined) {
        throw new Error('conversation is not available for this session')
      }
      const input = conversation.input.for(scope)
      const existing = input.state.getSnapshot().draft.trim()
      if (existing !== '') {
        input.setDraft(`${text}\n\n${existing}`)
        input.focus()
        return 'held'
      }
      input.setDraft(text)
      input.submit()
      return 'submitted'
    },
  }
}
