import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolsService } from '@deepseek-ai/dsh-tools'
import type { ExternalAgentConfigStore } from './config-store.ts'
import type { HostToolOption } from './types.ts'

/** Tool-name prefixes that pass through by default for backward compatibility. */
export const DEFAULT_HOST_TOOL_PREFIXES = ['dsh_manager_'] as const

/**
 * Explicit default passthrough set alongside the manager prefix: Dsh Manager
 * session tools plus the scheduling tools shipped with the harness `standard`
 * preset. Tools outside this set (and outside the prefixes) start disabled and
 * become available once the user checks them in settings.
 */
export const DEFAULT_HOST_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  'submit_report',
  'ask_user',
  'post_mr_comment',
  'set_jira_status',
  'check_branch_rebase',
  'local_merge_branch',
  'push_branch',
  'create_mr_or_pr',
  'register_worktree',
  'record_triage_batch',
  'record_decision',
  'record_route',
  'suggest_end',
  'keep_open',
  'propose_policy',
  'record_followup',
  'record_review',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
])

export function isDefaultHostToolName(name: string): boolean {
  return DEFAULT_HOST_TOOL_NAMES.has(name)
    || DEFAULT_HOST_TOOL_PREFIXES.some(prefix => name.startsWith(prefix))
}

/** Runtime shape differences between dsh-tools 0.2.2 (`definitions`/`executable`) and 0.2.3 (`getAll`/`get`). */
interface ToolsCompat {
  getAll?(scope?: unknown): readonly ToolDefinition[]
  definitions?(scope?: unknown): readonly ToolDefinition[]
  get?(name: string, scope?: unknown): ToolDefinition | undefined
  executable?(name: string, scope?: unknown): ToolDefinition | undefined
}

let reportedUnlistableScope = false

function isUnlistableScopeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /unlistable scope|(?:no|without)(?: a)? (?:selected )?root/iu.test(message)
}

function listVisibleTools(tools: ToolsService, scope?: Agent): readonly ToolDefinition[] {
  const compat = tools as unknown as ToolsCompat
  const read = compat.getAll ?? compat.definitions
  if (read === undefined) return []
  try {
    return read.call(tools, scope)
  } catch (error) {
    if (!isUnlistableScopeError(error)) throw error
    if (!reportedUnlistableScope) {
      reportedUnlistableScope = true
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[external-agents] skipping a host tool scope that cannot enumerate tools: ${message}`)
    }
    return []
  }
}

function findVisibleTool(tools: ToolsService, name: string, scope?: Agent): ToolDefinition | undefined {
  const compat = tools as unknown as ToolsCompat
  if (compat.executable !== undefined) {
    const found = compat.executable.call(tools, name, scope)
    if (found !== undefined) return found
  }
  return compat.get?.call(tools, name, scope)
}

/** Scope a catalogued tool executes in: the calling Agent when it sees the tool, otherwise a host Agent that does. */
export interface HostToolResolution {
  readonly definition: ToolDefinition
  readonly agent: Agent | undefined
}

export class HostToolCatalog {
  constructor(
    private readonly ctx: Context,
    private readonly configStore?: ExternalAgentConfigStore,
  ) {}

  private toolsSvc(): ToolsService | undefined {
    return this.ctx.get('tools') as ToolsService | undefined
  }

  private liveAgents(): readonly Agent[] {
    const agents = this.ctx.get('agents') as AgentRegistry | undefined
    return agents?.list() ?? []
  }

  private overrides(): Readonly<Record<string, boolean>> {
    return this.configStore?.getHostToolOverrides() ?? {}
  }

  /** Whether a tool may be bridged right now: explicit override wins over the stable default. */
  isEnabled(name: string): boolean {
    const overrides = this.overrides()
    if (Object.hasOwn(overrides, name)) return overrides[name] === true
    return isDefaultHostToolName(name)
  }

  private registeredTools(): Map<string, ToolDefinition> {
    const tools = this.toolsSvc()
    const found = new Map<string, ToolDefinition>()
    if (tools === undefined) return found
    const add = (definitions: readonly ToolDefinition[]): void => {
      for (const definition of definitions) {
        if (!found.has(definition.name)) found.set(definition.name, definition)
      }
    }
    add(listVisibleTools(tools))
    for (const agent of this.liveAgents()) {
      add(listVisibleTools(tools, agent))
    }
    return found
  }

  /**
   * Full checkbox catalog for the settings page: host tools that are actually
   * registered (globally or in a live Agent scope), plus persisted overrides
   * whose tool may no longer be registered so the user can revoke or re-enable
   * them. Default names alone are never listed: an unregistered tool is not a
   * real passthrough option.
   */
  listOptions(): readonly HostToolOption[] {
    const registered = this.registeredTools()
    const names = new Set<string>(registered.keys())
    for (const name of Object.keys(this.overrides())) names.add(name)
    return [...names]
      .filter(name => name.trim() !== '')
      .sort((left, right) => {
        const leftDefault = isDefaultHostToolName(left) ? 0 : 1
        const rightDefault = isDefaultHostToolName(right) ? 0 : 1
        if (leftDefault !== rightDefault) return leftDefault - rightDefault
        return left.localeCompare(right)
      })
      .map(name => ({
        name,
        description: registered.get(name)?.description ?? '',
        isDefault: isDefaultHostToolName(name),
        enabled: this.isEnabled(name),
      }))
  }

  /**
   * Resolve the execution scope for one enabled tool: the caller session's own
   * Agent scope, then the unscoped host definition. Another live Agent's scope
   * is deliberately never borrowed — executing there would bind the call to a
   * different session (for `schedule_create`/`schedule_edit` that silently
   * retargets `target: 'this_session'` at the wrong session, and for manager
   * tools it would run under another ticket/evaluation closure).
   */
  resolveForCall(name: string, sessionAgent?: Agent): HostToolResolution | undefined {
    const tools = this.toolsSvc()
    if (tools === undefined || !this.isEnabled(name)) return undefined
    if (sessionAgent !== undefined) {
      const definition = findVisibleTool(tools, name, sessionAgent)
      if (definition !== undefined) return { definition, agent: sessionAgent }
    }
    const definition = findVisibleTool(tools, name)
    return definition === undefined ? undefined : { definition, agent: undefined }
  }
}
