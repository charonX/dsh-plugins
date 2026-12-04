import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { postGitLabComment, setJiraStatus } from './channel/channel-core.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerChannel: DshManagerChannel
  }
}

export interface ChannelConfig {}

export const ChannelConfig: z<ChannelConfig> = z.object({})

export class DshManagerChannel extends Service {
  static inject = ['dshManagerConnections']

  static Config: z<ChannelConfig> = ChannelConfig

  constructor(ctx: Context, config: ChannelConfig) {
    super(ctx, 'dshManagerChannel')
    void config
  }

  async execute(tool: string, connectionId: string, payload: unknown): Promise<{ ok: boolean; detail: string }> {
    const facts = await this.ctx.dshManagerConnections.resolveConnectionFacts(connectionId)
    if (facts === undefined) {
      return { ok: false, detail: `connection ${connectionId} has no usable credential` }
    }
    if (tool === 'post_mr_comment') {
      const result = await postGitLabComment(facts.baseUrl, facts.auth, payload as Parameters<typeof postGitLabComment>[2])
      return { ok: result.ok, detail: result.ok ? `note ${result.id ?? ''} posted`.trim() : result.detail }
    }
    if (tool === 'set_jira_status') {
      const result = await setJiraStatus(facts.baseUrl, facts.auth, payload as Parameters<typeof setJiraStatus>[2])
      return { ok: result.ok, detail: result.ok ? 'transition applied' : result.detail }
    }
    return { ok: false, detail: `no channel route for tool ${tool}` }
  }
}

export default DshManagerChannel
