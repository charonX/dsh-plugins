import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConversationViewsProps, WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'media-station.conversation': { kind: 'single'; scope: 'session' }
  }
}

const ignoreWorkspacePick: WorkspaceSelectedHandler = () => Promise.resolve()

function MediaStationChatView({ renderSlot }: ConversationViewsProps) {
  return <>{renderSlot('conversation.session', { view: 'chat' })}</>
}

export function MediaStationConversation(
  { renderFactorySlot }: PropsRuntime<'media-station.conversation'> & PropsRenderFactories,
) {
  return (
    <>
      {renderFactorySlot(
        'conversation.content',
        {
          variant: 'embedded',
          phase: 'active',
          hero: false,
          headline: '',
          onWorkspaceSelected: ignoreWorkspacePick,
        },
        { slots: { views: MediaStationChatView } },
      )}
    </>
  )
}
