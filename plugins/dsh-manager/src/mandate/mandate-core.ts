import { mandateRecord, type Mandate } from '../board-domain.ts'

export type { Mandate }

/** The surfaces a mandate's scope names: comma-separated, trimmed, case-folded. */
export function scopeItems(scope: string): readonly string[] {
  return scope.split(',').map(item => item.trim().toLowerCase()).filter(item => item !== '')
}

export function mandateCovers(parentScope: string, proposedScope: string): boolean {
  const parent = new Set(scopeItems(parentScope))
  const proposed = scopeItems(proposedScope)
  if (proposed.length === 0) return false
  return proposed.every(item => parent.has(item))
}

export type FollowUpDecision =
  | { readonly path: 'direct'; readonly mandate: Mandate }
  | { readonly path: 'needs-approval'; readonly mandate: Mandate }

/**
 * Inherit the parent's mandate for one follow-up: an equal-or-narrower scope
 * mints directly; a widened scope needs the human's approval, and the
 * proposed mandate rides the decision so approving it mints exactly what
 * was proposed.
 */
export function inheritMandate(parent: Mandate, proposedScope: string): FollowUpDecision {
  const mandate = mandateRecord.parse({
    strength: parent.strength,
    scope: proposedScope,
    policyVersion: parent.policyVersion,
  })
  return mandateCovers(parent.scope, proposedScope)
    ? { path: 'direct', mandate }
    : { path: 'needs-approval', mandate }
}
