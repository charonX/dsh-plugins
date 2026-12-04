import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import {
  discoverWorkspaceSkills,
  type DiscoveredSkill,
  type HostSkillsPort,
} from './dispatch/workspace-skills.ts'
import {
  discoverPlaybooks,
  loadPlaybookSource,
  toDiscoveredPlaybookView,
} from './flow/playbook-catalog.ts'
import {
  flowDefSchema,
  flowIdSchema,
  flowImportPlaybookInputSchema,
  flowInputSchema,
  flowPresetApplyInputSchema,
  flowSyncPlaybookInputSchema,
  flowUpdateInputSchema,
  type DiscoveredPlaybook,
  type FlowDef,
  type FlowIdInput,
  type FlowImportPlaybookInput,
  type FlowInput,
  type FlowPresetApplyInput,
  type FlowSyncPlaybookInput,
  type FlowUpdateInput,
} from './flow/flow-ir.ts'
import { compilePlaybookToFlow } from './flow/playbook-compiler.ts'
import type { TeamConfigStatusView } from './team-config/team-config-core.ts'
import type {} from './team-config-service.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerFlow: DshManagerFlow
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'dshManager/flow-not-found': { readonly flowId: string }
    'dshManager/flow-invalid': { readonly reason: string }
  }
}

export interface FlowServiceConfig {
  /** Optional working directory hint for discovering `skills/playbooks/*.md` and workspace skills. */
  playbookCwd?: string
}

export const FlowServiceConfig: z<FlowServiceConfig> = z.object({
  playbookCwd: z.string(),
})

function uniqueFlowName(baseName: string, existingNames: ReadonlySet<string>): string {
  if (!existingNames.has(baseName)) return baseName
  let idx = 2
  while (existingNames.has(`${baseName} (${idx})`)) {
    idx += 1
  }
  return `${baseName} (${idx})`
}

export class DshManagerFlow extends TypertRemoteService {
  static inject = ['dshManagerTeamConfig']

  static Config: z<FlowServiceConfig> = FlowServiceConfig

  private readonly playbookCwdConfig: string | undefined

  constructor(ctx: Context, config: FlowServiceConfig = {}) {
    super(ctx, 'dshManagerFlow', { namespace: 'dshManager' })
    this.playbookCwdConfig = config.playbookCwd
  }

  protected async [Service.init](): Promise<void> {}

  private hostSkills(): HostSkillsPort | undefined {
    return (this.ctx as unknown as { get?: (key: string) => unknown }).get?.('skills') as HostSkillsPort | undefined
  }

  private defaultCwd(): string {
    if (this.playbookCwdConfig !== undefined && this.playbookCwdConfig.trim() !== '') {
      return this.playbookCwdConfig
    }
    const reg = (this.ctx as unknown as {
      get?: (key: string) => { list?: () => readonly { readonly path?: string }[] } | undefined
    }).get?.('workspaceRegistry')
    const firstPath = reg?.list?.()?.[0]?.path
    return firstPath !== undefined && firstPath !== '' ? firstPath : process.cwd()
  }

  /** All configured flows, oldest first. */
  list(): readonly FlowDef[] {
    return this.ctx.dshManagerTeamConfig.flows()
  }

  /** Resolve one flow by id, or throw `dshManager/flow-not-found`. */
  require(flowId: string): FlowDef {
    const hit = this.list().find(flow => flow.id === flowId)
    if (hit === undefined) {
      throw new RemoteError('dshManager/flow-not-found', `flow ${flowId} does not exist`, { flowId })
    }
    return hit
  }

  @Remote
  async flowList(): Promise<{ readonly flows: readonly FlowDef[] }> {
    if (
      !this.ctx.dshManagerTeamConfig.hasSyncedWorkspacePlaybooks()
      && this.list().some(flow => flow.source?.kind === 'file')
    ) {
      await this.ctx.dshManagerTeamConfig.syncWorkspacePlaybooks(this.defaultCwd(), { includeAllWorkspace: true })
    }
    return { flows: this.list() }
  }

  @Remote
  async flowAdd(rawInput: FlowInput): Promise<{ readonly flow: FlowDef }> {
    const input = flowInputSchema.parse(rawInput)
    const now = Date.now()
    const record = flowDefSchema.parse({
      id: `flow-${crypto.randomUUID()}`,
      name: input.name,
      enabled: input.enabled ?? true,
      when: input.when,
      body: input.body,
      createdAt: now,
      updatedAt: now,
    })
    try {
      await this.ctx.dshManagerTeamConfig.mutate(doc => ({
        ...doc,
        flows: [...doc.flows, record],
      }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('dshManager/flow-invalid', reason, { reason })
    }
    return { flow: record }
  }

  @Remote
  async flowUpdate(rawInput: FlowUpdateInput): Promise<{ readonly flow: FlowDef }> {
    const input = flowUpdateInputSchema.parse(rawInput)
    const current = this.require(input.flowId)
    const next = flowDefSchema.parse({
      ...current,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.when === undefined ? {} : { when: input.when }),
      ...(input.body === undefined ? {} : { body: input.body }),
      updatedAt: Date.now(),
    })
    try {
      await this.ctx.dshManagerTeamConfig.mutate(doc => ({
        ...doc,
        flows: doc.flows.map(item => (item.id === next.id ? next : item)),
      }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('dshManager/flow-invalid', reason, { reason })
    }
    return { flow: next }
  }

  @Remote
  async flowRemove(rawInput: FlowIdInput): Promise<{ readonly removed: boolean }> {
    const { flowId } = flowIdSchema.parse(rawInput)
    this.require(flowId)
    await this.ctx.dshManagerTeamConfig.mutate(doc => ({
      ...doc,
      flows: doc.flows.filter(item => item.id !== flowId),
    }))
    return { removed: true }
  }

  /** Import a Playbook Skill or Markdown file as a manifest (compiled once, cached by hash). */
  @Remote
  async flowImportPlaybook(rawInput: FlowImportPlaybookInput): Promise<{
    readonly flow: FlowDef
    readonly cacheHit: boolean
    readonly status: TeamConfigStatusView
  }> {
    const input = flowImportPlaybookInputSchema.parse(rawInput)
    const cwd = input.cwd ?? this.defaultCwd()
    const hostSkills = this.hostSkills()
    let content = input.content
    let resolvedRef = input.ref
    if (content === undefined || content.trim() === '') {
      if (input.kind === 'markdown') {
        throw new RemoteError('dshManager/flow-invalid', 'markdown content is required when kind="markdown"', {
          reason: 'markdown content is required',
        })
      }
      try {
        const loaded = await loadPlaybookSource(input.kind, input.ref, cwd, hostSkills)
        content = loaded.content
        resolvedRef = loaded.resolvedRef
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new RemoteError('dshManager/flow-invalid', reason, { reason })
      }
    }
    const existing = this.list().find(f => f.source?.ref === resolvedRef || f.source?.ref === input.ref)
    const result = await compilePlaybookToFlow({
      kind: input.kind === 'markdown' ? 'file' : input.kind,
      ref: resolvedRef,
      content,
      ...(existing === undefined ? {} : { existingFlow: existing }),
    })
    if (!result.cacheHit) {
      await this.ctx.dshManagerTeamConfig.mutate((doc) => {
        const exists = doc.flows.some(f => f.id === result.flow.id)
        return {
          ...doc,
          flows: exists
            ? doc.flows.map(f => (f.id === result.flow.id ? result.flow : f))
            : [...doc.flows, result.flow],
        }
      })
    }
    return {
      flow: result.flow,
      cacheHit: result.cacheHit,
      status: this.ctx.dshManagerTeamConfig.status(),
    }
  }

  /** Re-check a manifest's source hash and refresh only if the playbook changed. */
  @Remote
  async flowSyncPlaybook(rawInput: FlowSyncPlaybookInput): Promise<{
    readonly flow: FlowDef
    readonly cacheHit: boolean
    readonly status: TeamConfigStatusView
  }> {
    const input = flowSyncPlaybookInputSchema.parse(rawInput)
    const current = this.require(input.flowId)
    if (current.source === undefined) {
      return { flow: current, cacheHit: true, status: this.ctx.dshManagerTeamConfig.status() }
    }
    const cwd = input.cwd ?? this.defaultCwd()
    let loaded: { readonly resolvedKind: 'skill' | 'file'; readonly resolvedRef: string; readonly content: string }
    try {
      loaded = await loadPlaybookSource(current.source.kind, current.source.ref, cwd, this.hostSkills())
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('dshManager/flow-invalid', reason, { reason })
    }
    const result = await compilePlaybookToFlow({
      kind: loaded.resolvedKind,
      ref: loaded.resolvedRef,
      content: loaded.content,
      existingFlow: current,
    })
    if (!result.cacheHit) {
      await this.ctx.dshManagerTeamConfig.mutate(doc => ({
        ...doc,
        flows: doc.flows.map(f => (f.id === current.id ? result.flow : f)),
      }))
    }
    return {
      flow: result.flow,
      cacheHit: result.cacheHit,
      status: this.ctx.dshManagerTeamConfig.status(),
    }
  }

  @Remote
  async flowPresetApply(rawInput: FlowPresetApplyInput): Promise<{
    readonly flow: FlowDef
    readonly status: TeamConfigStatusView
  }> {
    const input = flowPresetApplyInputSchema.parse(rawInput)
    const cwd = this.defaultCwd()
    const catalog = await discoverPlaybooks(cwd)
    const entry = catalog.find(item => item.id === input.presetId)
    if (entry === undefined) {
      throw new RemoteError('dshManager/flow-invalid', `unknown preset "${input.presetId}"`, {
        reason: `unknown preset "${input.presetId}"`,
      })
    }
    const compiled = await compilePlaybookToFlow({
      kind: 'file',
      ref: entry.ref,
      content: entry.content,
    })
    let created!: FlowDef
    await this.ctx.dshManagerTeamConfig.mutate((doc) => {
      const existingNames = new Set(doc.flows.map(flow => flow.name))
      created = flowDefSchema.parse({
        ...compiled.flow,
        id: `flow-${crypto.randomUUID()}`,
        name: uniqueFlowName(compiled.flow.name, existingNames),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      return { ...doc, flows: [...doc.flows, created] }
    })
    return { flow: created, status: this.ctx.dshManagerTeamConfig.status() }
  }

  /** List all discovered Playbooks (workspace `skills/playbooks/*.md` priority + plugin built-ins). */
  @Remote
  async playbookCatalog(rawInput?: { readonly cwd?: string }): Promise<{ readonly playbooks: readonly DiscoveredPlaybook[] }> {
    const cwd = rawInput?.cwd !== undefined && rawInput.cwd !== '' ? rawInput.cwd : this.defaultCwd()
    if (
      !this.ctx.dshManagerTeamConfig.hasSyncedWorkspacePlaybooks()
      && this.list().some(flow => flow.source?.kind === 'file')
    ) {
      await this.ctx.dshManagerTeamConfig.syncWorkspacePlaybooks(cwd, { includeAllWorkspace: true })
    }
    const entries = await discoverPlaybooks(cwd)
    return { playbooks: entries.map(toDiscoveredPlaybookView) }
  }

  /** Synchronize workspace `skills/playbooks/*.md` manifests into `team-config.yaml`. */
  @Remote
  async flowSyncWorkspace(rawInput?: { readonly cwd?: string }): Promise<{
    readonly flows: readonly FlowDef[]
    readonly added: number
    readonly updated: number
    readonly status: TeamConfigStatusView
  }> {
    const cwd = rawInput?.cwd !== undefined && rawInput.cwd !== '' ? rawInput.cwd : this.defaultCwd()
    const result = await this.ctx.dshManagerTeamConfig.syncWorkspacePlaybooks(cwd, {
      includeAllWorkspace: true,
      forceMissing: true,
    })
    return {
      flows: result.flows,
      added: result.added,
      updated: result.updated,
      status: result.status,
    }
  }

  /** List all discovered Skills across workspace roots and host `ctx.skills` (including skills-manager). */
  @Remote
  async skillCatalog(rawInput?: { readonly cwd?: string }): Promise<{ readonly skills: readonly DiscoveredSkill[] }> {
    const cwd = rawInput?.cwd !== undefined && rawInput.cwd !== '' ? rawInput.cwd : this.defaultCwd()
    const skills = await discoverWorkspaceSkills(cwd, this.hostSkills())
    return { skills }
  }
}

export default DshManagerFlow
