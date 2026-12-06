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

/**
 * Classify one tool call into its action category.
 * @param toolName - the tool the executor called.
 * @returns the category, or `undefined` when the tool is not an external write.
 */
export function categorizeTool(toolName: string): ActionCategory | undefined {
  return TOOL_CATEGORIES[toolName]
}

export function requiresApproval(category: ActionCategory): boolean {
  return ACTION_CATEGORIES.includes(category)
}
