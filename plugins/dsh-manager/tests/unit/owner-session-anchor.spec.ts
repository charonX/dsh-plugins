/**
 * Owner sessions must be created with a `meta.cwd` the harness can attach to a
 * workspace, otherwise they land in the sidebar's "Ungrouped" bucket. The
 * anchor falls back to the ticket directory when the working-directory service
 * is unavailable, so the agent never runs in the wrong place.
 */
import { expect, test } from 'vitest'
import { ownerSessionAnchor } from '../../src/owner/owner-types.ts'

const workspacePath = '/repo/workspace'
const ticketCwd = '/repo/workspace/sub-project'

test('anchors at the workspace path when the agent can move afterwards', () => {
  expect(ownerSessionAnchor({ cwd: ticketCwd, workspacePath, canSwitchWorkingDirectory: true })).toBe(workspacePath)
})

test('anchors at the workspace path when the ticket already runs there', () => {
  expect(ownerSessionAnchor({ cwd: workspacePath, workspacePath, canSwitchWorkingDirectory: false })).toBe(workspacePath)
})

test('keeps the ticket directory when the working directory cannot be switched', () => {
  expect(ownerSessionAnchor({ cwd: ticketCwd, workspacePath, canSwitchWorkingDirectory: false })).toBe(ticketCwd)
})

test('keeps the ticket directory when no workspace was resolved', () => {
  expect(ownerSessionAnchor({ cwd: ticketCwd, canSwitchWorkingDirectory: true })).toBe(ticketCwd)
})
