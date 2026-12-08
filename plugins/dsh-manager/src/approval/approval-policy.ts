/**
 * Every action category that always needs a human's approval: the executor's
 * external writes and the Steward's mandate expansion when a follow-up ticket
 * would widen its parent's Mandate (spec story 62).
 */
export const ACTION_CATEGORIES = [
  'comment', 'push-branch', 'open-mr', 'merge-mr',
  'jira-transition', 'rerun-pipeline',
  'delete-data', 'modify-credentials',
  'mandate-expansion',
] as const
export type ActionCategory = (typeof ACTION_CATEGORIES)[number]
/** Read-only compatibility for records written before the Policy feature was retired. */
export const LEGACY_ACTION_CATEGORIES = ['policy-change'] as const
export type StoredActionCategory = ActionCategory | (typeof LEGACY_ACTION_CATEGORIES)[number]

export const TOOL_CATEGORIES: Readonly<Record<string, ActionCategory>> = {
  'post_mr_comment': 'comment',
  'set_jira_status': 'jira-transition',
  'local_merge_branch': 'merge-mr',
  'push_branch': 'push-branch',
  'create_mr_or_pr': 'open-mr',
}

export function categorizeTool(toolName: string): ActionCategory | undefined {
  return TOOL_CATEGORIES[toolName]
}

export function requiresApproval(category: ActionCategory): boolean {
  return ACTION_CATEGORIES.includes(category)
}

export function approvalQuestion(category: string, toolName: string, payload: unknown): string {
  if (category === 'merge-mr' && typeof payload === 'object' && payload !== null) {
    const target = (payload as { targetBranch?: unknown }).targetBranch
    if (typeof target === 'string' && target.trim() !== '') {
      return `approve merging this ticket's branch into "${target.trim()}"? (${toolName})`
    }
  }
  return `the owner requested ${category} through ${toolName}`
}
