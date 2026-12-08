export const MAX_RENDERED_PROMPT_BYTES = 16_384

export function truncateUtf8Bytes(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false }
  const slice = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8')
  return { text: slice.replace(/\uFFFD$/, ''), truncated: true }
}

export function buildStewardBatchEvalPrompt(input: {
  readonly items: readonly string[]
  readonly portfolio: readonly string[]
  readonly repoContext: readonly string[]
}): string {
  const threadCount = input.items.filter(line => /^\d+\.\s+thread\s+/.test(line)).length
  const count = threadCount > 0 ? threadCount : Math.max(1, input.items.length - 1)
  return [
    `Batch-triage ${count} pending threads (decide whether each one becomes a ticket, and what it covers).`,
    ...input.items,
    ...input.portfolio,
    ...input.repoContext,
    'Dedup & consolidation rule: If an incoming thread is already resolved or actively covered by a portfolio ticket above, pass action="ignore" with supersededBy="<ticketId>". Do not turn overlapping same-repo audit findings into N independent parallel tickets without isolation/order.',
    'Sequencing rule: pass dependsOn=["<ticketId>"] if the new ticket touches the same repository/plugin/files or shares build/test state with another ticket; otherwise omit dependsOn to run in parallel.',
    'Playbook rule: do not pick a playbook; the ticket owner session chooses it from the flow catalog when it starts.',
    'Submit every decision through record_triage_batch (passing evalId, action, strength, title, scope, rationale, optional supersededBy and dependsOn). You may call record_decision for individual items.',
  ].filter(Boolean).join('\n\n')
}

export function buildStewardEvalPrompt(input: {
  readonly threadId: string
  readonly evalId: string
  readonly triggers: readonly string[]
  readonly portfolio: readonly string[]
}): string {
  return [
    `Evaluate the pending changes of thread ${input.threadId} (eval ${input.evalId}).`,
    ...input.triggers,
    ...input.portfolio,
    'Dedup rule: If this thread is already resolved or being handled by an active/recent portfolio ticket above, call record_decision with action="ignore" and supersededBy="<ticketId>".',
    'Decide through the record_decision tool: accept the work explicitly supported by the triggers, or ignore or stop it.',
  ].filter(Boolean).join('\n\n')
}

export function buildStewardEndSuggestionPrompt(input: {
  readonly ticketId: string
  readonly triggerDetails: readonly string[]
}): string {
  return [
    `The external object behind ticket ${input.ticketId} may have ended.`,
    ...input.triggerDetails,
    'Suggest closing the ticket through suggest_end only if the trigger confirms it is closed/merged; otherwise call keep_open.',
  ].filter(Boolean).join('\n\n')
}
