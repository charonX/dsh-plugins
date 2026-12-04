import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  CREDENTIAL_OWNER, connectionsDomain,
  credentialIdOf,
  type ConnectionId, type ConnectionRecord, type ConnectionStatus,
  type ConnectorKind, type DeploymentKind,
} from './connections/connections-domain.ts'
import { jiraConnector } from './connections/jira-connector.ts'
import { glabInstallCommand } from './connections/glab-dependency.ts'
import type { ConnectivityResult } from './connections/wire-types.ts'
import { createGitLabConnector } from './connections/gitlab-connector.ts'
import { connectionAddInputSchema, connectionCredentialInputSchema, connectionUpdateInputSchema, type AuthMethod, type ConnectionAddInput, type ConnectionAuth, type ConnectionCredentialInput, type ConnectionUpdateInput, type ConnectionView } from './connections/wire-types.ts'
import { getOptionalService } from './optional-service.ts'
import type { DshManagerMappings } from './mappings-service.ts'
import type { DshManagerSources } from './sources-service.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerConnections: DshManagerConnections
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'dshManager/connection-not-found': { readonly id: string }
    'dshManager/connection-invalid': { readonly id: string }
  }
}

export interface ConnectionsConfig {}

export const ConnectionsConfig: z<ConnectionsConfig> = z.object({})

/** One connection as the wire sees it — never carries the credential. */
export type { ConnectionView }
/** Input of adding a connection; the secret goes to the credentials store. */
export type { ConnectionAddInput }
export type { ConnectionUpdateInput }
export type { ConnectionCredentialInput }

function viewOf(record: ConnectionRecord): ConnectionView {
  return {
    id: record.id,
    connector: record.connector,
    name: record.name,
    deployment: record.deployment,
    baseUrl: record.baseUrl,
    authMethod: record.authMethod,
    ...(record.authIdentity === undefined ? {} : { authIdentity: record.authIdentity }),
    enabled: record.enabled,
    status: record.status,
    ...(record.testedAt === undefined ? {} : { testedAt: record.testedAt }),
    ...(record.connector === 'gitlab' && record.status === 'dependency-missing'
      ? { installCommand: glabInstallCommand(process.platform) }
      : {}),
  }
}

function statusOf(result: ConnectivityResult, previous: ConnectionStatus): ConnectionStatus {
  if (result.ok) return 'ok'
  if (result.reason === 'unreachable') return previous
  if (result.reason === 'dependency-missing') return 'dependency-missing'
  return 'invalid-credentials'
}

type Connectivity = (typeof jiraConnector)

const CONNECTORS: Record<ConnectorKind, Connectivity> = {
  jira: jiraConnector,
  gitlab: createGitLabConnector(),
}

export class DshManagerConnections extends TypertRemoteService {
  static inject = ['storageDomain', 'credentials']

  static Config: z<ConnectionsConfig> = ConnectionsConfig

  private domain?: Domain<typeof connectionsDomain>

  constructor(ctx: Context, config: ConnectionsConfig) {
    super(ctx, 'dshManagerConnections', { namespace: 'dshManager' })
    void config
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(connectionsDomain)
    this.domain = domain
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close connections domain')
  }

  @Remote
  async connectionList(): Promise<{ readonly connections: readonly ConnectionView[] }> {
    const connections = [...this.domain!.table('connections').entries()]
      .map(([, record]) => viewOf(record))
    return { connections }
  }

  @Remote
  async connectionAdd(rawInput: ConnectionAddInput): Promise<ConnectionView> {
    const input = connectionAddInputSchema.parse(rawInput)
    const id = crypto.randomUUID()
    const record: ConnectionRecord = {
      id,
      connector: input.connector,
      name: input.name,
      deployment: input.deployment,
      baseUrl: input.baseUrl,
      authMethod: input.authMethod,
      ...(input.authIdentity === undefined ? {} : { authIdentity: input.authIdentity }),
      enabled: true,
      status: 'unconfigured',
    }
    await this.domain!.table('connections').put(id as ConnectionId, record)
    await this.storeCredential(id, input.authMethod, input.authIdentity, input.secret)
    return (await this.probe(id)).view
  }

  @Remote
  async connectionUpdate(rawInput: ConnectionUpdateInput): Promise<ConnectionView> {
    const input = connectionUpdateInputSchema.parse(rawInput)
    const record = await this.requireRecord(input.id)
    const authMethod = input.authMethod ?? record.authMethod
    const authIdentity = authMethod === 'basic'
      ? input.authIdentity ?? record.authIdentity
      : input.authIdentity
    if (authMethod === 'basic' && authIdentity === undefined) {
      throw new RemoteError('dshManager/connection-invalid', 'basic auth needs an identity (username or email)', { id: input.id })
    }
    const updated: ConnectionRecord = {
      ...record,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.deployment === undefined ? {} : { deployment: input.deployment }),
      ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
      authMethod,
      ...(authIdentity === undefined ? {} : { authIdentity }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    }
    await this.domain!.table('connections').put(updated.id as ConnectionId, updated)
    if (input.secret !== undefined) {
      await this.storeCredential(input.id, authMethod, authIdentity, input.secret)
    }
    return (await this.probe(input.id)).view
  }

  @Remote
  async connectionTest(id: string): Promise<ConnectivityResult> {
    return (await this.probe(id)).result
  }

  @Remote
  async connectionUpdateCredential(rawInput: ConnectionCredentialInput): Promise<ConnectionView> {
    const input = connectionCredentialInputSchema.parse(rawInput)
    const record = await this.requireRecord(input.id)
    await this.storeCredential(input.id, record.authMethod, record.authIdentity, input.secret)
    return (await this.probe(input.id)).view
  }

  @Remote
  async connectionDeleteInfo(id: string): Promise<{ sources: number; mappings: number }> {
    await this.requireRecord(id)
    const sources = getOptionalService<DshManagerSources>(this.ctx, 'dshManagerSources')
    const mappings = getOptionalService<DshManagerMappings>(this.ctx, 'dshManagerMappings')
    return {
      sources: (await sourceIdsUsing(sources, id)).length,
      mappings: (await mappingIdsUsing(mappings, id)).length,
    }
  }

  @Remote
  async connectionRemove(id: string): Promise<void> {
    await this.requireRecord(id)
    const sources = getOptionalService<DshManagerSources>(this.ctx, 'dshManagerSources')
    if (sources !== undefined) {
      for (const sourceId of await sourceIdsUsing(sources, id)) {
        await sources.sourceRemove({ id: sourceId })
      }
    }
    const mappings = getOptionalService<DshManagerMappings>(this.ctx, 'dshManagerMappings')
    if (mappings !== undefined) {
      for (const mappingId of await mappingIdsUsing(mappings, id)) {
        await mappings.mappingRemove({ id: mappingId })
      }
    }
    await this.ctx.credentials.deleteRecord(this.credentialKey(id))
    await this.domain!.table('connections').delete(id as ConnectionId)
  }

  private async storeCredential(
    id: string,
    authMethod: AuthMethod,
    authIdentity: string | undefined,
    secret: string,
  ): Promise<void> {
    await this.ctx.credentials.modifyRecord(this.credentialKey(id), async () => authMethod === 'basic'
      ? { kind: 'api-key', env: { username: authIdentity ?? '', password: secret } }
      : { kind: 'api-key', key: secret })
  }

  private credentialKey(id: string) {
    return credentialKey(CREDENTIAL_OWNER, credentialIdOf(id as ConnectionId))
  }

  private async resolveAuth(id: string, authMethod: AuthMethod): Promise<ConnectionAuth | undefined> {
    const record = await this.ctx.credentials.readRecord(this.credentialKey(id))
    if (authMethod === 'pat') {
      return record?.kind === 'api-key' && record.key !== undefined && record.key !== ''
        ? { kind: 'pat', pat: record.key }
        : undefined
    }
    const username = record?.kind === 'api-key' ? record.env?.['username'] : undefined
    const password = record?.kind === 'api-key' ? record.env?.['password'] : undefined
    return username !== undefined && username !== '' && password !== undefined && password !== ''
      ? { kind: 'basic', username, password }
      : undefined
  }

  private async requireRecord(id: string): Promise<ConnectionRecord> {
    const record = this.domain!.table('connections').get(id as ConnectionId)
    if (record === undefined) {
      throw new RemoteError('dshManager/connection-not-found', `connection ${id} does not exist`, { id })
    }
    return record
  }

  connectionName(id: string): string | undefined {
    return this.domain?.table('connections').get(id as ConnectionId)?.name
  }

  async resolveConnectionFacts(id: string): Promise<{ baseUrl: string; auth: ConnectionAuth } | undefined> {
    const record = this.domain!.table('connections').get(id as ConnectionId)
    if (record === undefined) return undefined
    const auth = await this.resolveAuth(id, record.authMethod)
    if (auth === undefined) return undefined
    return { baseUrl: record.baseUrl, auth }
  }

  private async probe(id: string): Promise<{ readonly view: ConnectionView; readonly result: ConnectivityResult }> {
    const record = await this.requireRecord(id)
    const connector = CONNECTORS[record.connector]
    if (connector === undefined) {
      throw new RemoteError('dshManager/connection-not-found', `no connector for kind ${record.connector}`, { id })
    }
    const auth = await this.resolveAuth(id, record.authMethod)
    const result = auth === undefined
      ? { ok: false as const, reason: 'invalid-credentials' as const, detail: 'no credential stored for this connection' }
      : await connector.test(record.deployment, record.baseUrl, auth)
    const status = statusOf(result, record.status)
    const updated: ConnectionRecord = { ...record, status, testedAt: Date.now() }
    await this.domain!.table('connections').put(id as ConnectionId, updated)
    return { view: viewOf(updated), result }
  }
}

/** Source instances bound to one connection; empty when the sources service is absent. */
async function sourceIdsUsing(sources: DshManagerSources | undefined, connectionId: string): Promise<readonly string[]> {
  if (sources === undefined) return []
  const { sources: rows } = await sources.sourceList()
  return rows.filter(source => source.connectionId === connectionId).map(source => source.id)
}

/** Mappings bound to one connection; empty when the mappings service is absent. */
async function mappingIdsUsing(mappings: DshManagerMappings | undefined, connectionId: string): Promise<readonly string[]> {
  if (mappings === undefined) return []
  const { mappings: rows } = await mappings.mappingList()
  return rows.filter(mapping => mapping.connectionId === connectionId).map(mapping => mapping.id)
}

export default DshManagerConnections
