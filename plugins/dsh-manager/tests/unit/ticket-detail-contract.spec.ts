import { describe, expect, test } from 'vitest'
import { assertTicketDetailTimeline, TimelineContractError } from '../../src/dispatch/ticket-detail-contract.ts'
import { TYPERT_REMOTE } from '../../src/remote.ts'

const BASE = {
  ticket: { id: 'ticket-1', title: 'Ship it', state: 'todo', threadId: 't-1', createdAt: 1, updatedAt: 1 },
  dispatches: [],
  deliverables: [],
  changes: [],
  followUps: [],
}

function detailOf(extra: Record<string, unknown>): Record<string, unknown> {
  return { ...BASE, ...extra }
}

describe('assertTicketDetailTimeline', () => {
  test('accepts a ledger declaration backed by an events array, empty included', () => {
    const empty = detailOf({ timeline: 'ledger', events: [] })
    expect(assertTicketDetailTimeline(empty)).toBe(empty)
    const populated = detailOf({ timeline: 'ledger', events: [{ id: 'event-1' }] })
    expect(assertTicketDetailTimeline(populated)).toBe(populated)
  })

  test('rejects a ledger declaration whose events are missing or not an array', () => {
    expect(() => assertTicketDetailTimeline(detailOf({ timeline: 'ledger' }))).toThrow(TimelineContractError)
    expect(() => assertTicketDetailTimeline(detailOf({ timeline: 'ledger', events: 'nope' }))).toThrow(TimelineContractError)
  })

  test('accepts an undeclared host that sends no events or an empty array', () => {
    expect(() => assertTicketDetailTimeline(detailOf({}))).not.toThrow()
    expect(() => assertTicketDetailTimeline(detailOf({ events: [] }))).not.toThrow()
  })

  test('rejects events without a ledger declaration', () => {
    expect(() => assertTicketDetailTimeline(detailOf({ events: [{ id: 'event-1' }] }))).toThrow(TimelineContractError)
  })

  test('rejects an unknown timeline source', () => {
    expect(() => assertTicketDetailTimeline(detailOf({ timeline: 'derived', events: [] }))).toThrow(TimelineContractError)
    expect(() => assertTicketDetailTimeline(detailOf({ timeline: null }))).toThrow(TimelineContractError)
  })
})

describe('the real ticketDetail wire entry', () => {
  function ticketDetailDecode(): (value: unknown) => unknown {
    const descriptor = TYPERT_REMOTE.descriptors.find(entry => entry.id.endsWith('#dshManager/ticketDetail'))
    if (descriptor === undefined) throw new Error('the ticketDetail descriptor is missing')
    if (descriptor.result.mode !== 'strict') throw new Error('the ticketDetail result is not strict')
    const decode = descriptor.result.decode
    if (decode === undefined) throw new Error('the ticketDetail result has no decode')
    return decode
  }

  test('decodes a self-consistent ledger payload', () => {
    expect(() => ticketDetailDecode()(detailOf({ timeline: 'ledger', events: [] }))).not.toThrow()
  })

  test('rejects the same violations a direct call rejects', () => {
    const decode = ticketDetailDecode()
    expect(() => decode(detailOf({ timeline: 'ledger' }))).toThrow(TimelineContractError)
    expect(() => decode(detailOf({ events: [{ id: 'event-1' }] }))).toThrow(TimelineContractError)
  })
})
