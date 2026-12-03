/** Routes a minted ticket to the playbook whose `when` best matches its text. */
import { expect, test } from 'vitest'
import type { FlowDef } from '../../src/flow/flow-ir.ts'
import type { TicketRecord } from '../../src/board-domain.ts'
import { pickPlaybookFor } from '../../src/steward-service.ts'

function flow(id: string, when: string): FlowDef {
  return { id, name: id, enabled: true, when, body: `${id} body`, steps: [], workspaceMode: 'auto', createdAt: 0, updatedAt: 0 }
}

function ticket(fields: { title?: string; scope?: string; acceptance?: string }): TicketRecord {
  return {
    id: 'T-1',
    title: fields.title ?? '',
    mandate: { strength: 'explicit', scope: fields.scope ?? '', policyVersion: '1' },
    acceptanceCriteria: fields.acceptance,
  } as unknown as TicketRecord
}

const DEV = flow('code-dev', '实现新功能、修复缺陷或重构代码')
const BUG = flow('bug-fix', '线上缺陷排查与修复，复现后改代码')
const DOC = flow('knowledge-creation', '整理文档、笔记与知识条目')

test('a single playbook always wins', () => {
  expect(pickPlaybookFor(ticket({ title: 'anything' }), [DEV])?.id).toBe('code-dev')
})

test('routes by the highest number of overlapping when-tokens', () => {
  const picked = pickPlaybookFor(ticket({ title: '登录流程缺陷复现并修复' }), [DOC, BUG, DEV])
  expect(picked?.id).toBe('bug-fix')
})

test('matches case-insensitively and falls back to the first playbook on a zero score', () => {
  const english = flow('english-dev', 'Implement a Feature or fix a bug')
  expect(pickPlaybookFor(ticket({ title: 'IMPLEMENT the feature' }), [DOC, english])?.id).toBe('english-dev')
  expect(pickPlaybookFor(ticket({ title: 'unrelated wording' }), [DOC, DEV])?.id).toBe('knowledge-creation')
})

test('reads acceptance criteria as part of the haystack', () => {
  const picked = pickPlaybookFor(ticket({ title: 'weekly report', acceptance: '整理知识条目并归档' }), [DEV, DOC])
  expect(picked?.id).toBe('knowledge-creation')
})
