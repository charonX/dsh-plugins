import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  mappingIdOf, mappingsDomain,
  type MappingId, type MappingRecord,
} from './mappings/mappings-domain.ts'
import { mappingRemoveInputSchema, mappingSetInputSchema, type MappingRemoveInput, type MappingSetInput, type MappingView, type ProjectRef } from './mappings/wire-types.ts'
import { MANUAL_CONNECTION_ID } from './sources/sources-domain.ts'

export type { MappingView, MappingSetInput, MappingRemoveInput, ProjectRef } from './mappings/wire-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerMappings: DshManagerMappings
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'dshManager/mapping-not-found': { readonly id: string }
    'dshManager/project-not-found': { readonly id: string }
  }
}

export interface MappingsConfig {}

export const MappingsConfig: z<MappingsConfig> = z.object({})

export class DshManagerMappings extends TypertRemoteService {
  static inject = ['storageDomain', 'workspaceRegistry', 'dshManagerConnections']

  static Config: z<MappingsConfig> = MappingsConfig

  private domain?: Domain<typeof mappingsDomain>

  constructor(ctx: Context, config: MappingsConfig) {
    super(ctx, 'dshManagerMappings', { namespace: 'dshManager' })
    void config
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(mappingsDomain)
    this.domain = domain
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close mappings domain')
  }

  @Remote
  async projectList(): Promise<{ readonly projects: readonly ProjectRef[] }> {
    return { projects: this.ctx.workspaceRegistry.list().map(workspace => ({ id: workspace.id, name: workspace.title })) }
  }

  @Remote
  async mappingList(): Promise<{ readonly mappings: readonly MappingView[] }> {
    const mappings = [...this.domain!.table('mappings').entries()]
      .map(([, record]) => record)
    const views = await Promise.all(mappings.map(async record => ({
      ...this.viewOf(record),
      valid: await this.projectValid(record.projectId),
    })))
    for (const mapping of views) {
      if (!mapping.valid) {
        this.ctx.logger?.warn('mapping %s points at missing project %s', mapping.id, mapping.projectId)
      }
    }
    return { mappings: views }
  }

  @Remote
  async mappingSet(rawInput: MappingSetInput): Promise<MappingView> {
    const input = mappingSetInputSchema.parse(rawInput)
    if (input.connectionId !== MANUAL_CONNECTION_ID) {
      const connections = await this.ctx.dshManagerConnections.connectionList()
      if (!connections.connections.some(connection => connection.id === input.connectionId)) {
        throw new RemoteError('dshManager/connection-not-found', `connection ${input.connectionId} does not exist`, { id: input.connectionId })
      }
    }
    if (!(await this.projectValid(input.projectId))) {
      throw new RemoteError('dshManager/project-not-found', `project ${input.projectId} does not exist`, { id: input.projectId })
    }
    const record: MappingRecord = {
      id: mappingIdOf(input.connectionId, input.external),
      connectionId: input.connectionId,
      external: input.external,
      projectId: input.projectId,
      updatedAt: Date.now(),
    }
    await this.domain!.table('mappings').put(record.id as MappingId, record)
    return this.viewOf(record)
  }

  @Remote
  async mappingRemove(rawInput: MappingRemoveInput): Promise<void> {
    const input = mappingRemoveInputSchema.parse(rawInput)
    this.requireRecord(input.id)
    await this.domain!.table('mappings').delete(input.id as MappingId)
  }

  projectOf(connectionId: string, external: string): string | undefined {
    return this.domain!.table('mappings').get(mappingIdOf(connectionId, external) as MappingId)?.projectId
  }

  private viewOf(record: MappingRecord): MappingView {
    return {
      id: record.id,
      connectionId: record.connectionId,
      external: record.external,
      projectId: record.projectId,
      updatedAt: record.updatedAt,
      valid: true,
    }
  }

  private async projectValid(projectId: string): Promise<boolean> {
    const workspace = this.ctx.workspaceRegistry.get(projectId as WorkspaceId)
    if (workspace === undefined) return false
    return await workspace.status() === 'ok'
  }

  private requireRecord(id: string): MappingRecord {
    const record = this.domain!.table('mappings').get(id as MappingId)
    if (record === undefined) {
      throw new RemoteError('dshManager/mapping-not-found', `mapping ${id} does not exist`, { id })
    }
    return record
  }
}

export default DshManagerMappings
