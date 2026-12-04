import { z as zod } from 'zod'

export type { ConnectorKind } from './connections-domain.ts'
import type { ConnectorKind } from './connections-domain.ts'

/** One connection as the wire sees it — never carries the credential. */
export interface ConnectionView {
  readonly id: string
  readonly connector: ConnectorKind
  readonly name: string
  readonly deployment: 'server-dc' | 'cloud'
  readonly baseUrl: string
  readonly authMethod: AuthMethod
  readonly authIdentity?: string
  readonly enabled: boolean
  readonly status: 'unconfigured' | 'dependency-missing' | 'invalid-credentials' | 'ok'
  readonly testedAt?: number
  readonly installCommand?: string
}

/** Input of adding a connection; the secret goes to the credentials store. */
export interface ConnectionAddInput {
  readonly connector: ConnectorKind
  readonly name: string
  readonly deployment: 'server-dc' | 'cloud'
  readonly baseUrl: string
  readonly authMethod: AuthMethod
  readonly authIdentity?: string
  readonly secret: string
}

export interface ConnectionUpdateInput {
  readonly id: string
  readonly name?: string
  readonly deployment?: 'server-dc' | 'cloud'
  readonly baseUrl?: string
  readonly authMethod?: AuthMethod
  readonly authIdentity?: string
  readonly secret?: string
  readonly enabled?: boolean
}

export interface ConnectionCredentialInput {
  readonly id: string
  readonly secret: string
}

const baseUrlSchema = zod.string().refine(value => {
  try { new URL(value); return true } catch { return false }
}, 'baseUrl must be an absolute URL')

export const connectionAddInputSchema = zod.object({
  connector: zod.enum(['jira', 'gitlab']),
  name: zod.string().min(1),
  deployment: zod.enum(['server-dc', 'cloud']),
  baseUrl: baseUrlSchema,
  authMethod: zod.enum(['pat', 'basic']),
  authIdentity: zod.string().min(1).optional(),
  secret: zod.string().min(1),
}).refine(
  input => input.authMethod === 'pat' || input.authIdentity !== undefined,
  'Basic auth needs an identity (username or email)',
)

export const connectionUpdateInputSchema = zod.object({
  id: zod.string().min(1),
  name: zod.string().min(1).optional(),
  deployment: zod.enum(['server-dc', 'cloud']).optional(),
  baseUrl: baseUrlSchema.optional(),
  authMethod: zod.enum(['pat', 'basic']).optional(),
  authIdentity: zod.string().min(1).optional(),
  secret: zod.string().min(1).optional(),
  enabled: zod.boolean().optional(),
})

export const connectionCredentialInputSchema = zod.object({
  id: zod.string().min(1),
  secret: zod.string().min(1),
})

export type AuthMethod = 'pat' | 'basic'

/**
 * The resolved credential face a Connector test authenticates with. The
 * secret never crosses back to the wire; this face is host-internal.
 */
export type ConnectionAuth =
  | { readonly kind: 'pat'; readonly pat: string }
  | { readonly kind: 'basic'; readonly username: string; readonly password: string }

export type ConnectivityResult =
  | { readonly ok: true }
  | {
    readonly ok: false
    readonly reason: 'dependency-missing' | 'unreachable' | 'invalid-credentials' | 'insufficient-permission'
    readonly detail: string
    readonly installCommand?: string
  }

export interface ConnectorConnectivity {
  test(deployment: 'server-dc' | 'cloud', baseUrl: string, auth: ConnectionAuth): Promise<ConnectivityResult>
}
