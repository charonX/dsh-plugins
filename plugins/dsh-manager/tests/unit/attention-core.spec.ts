/** The attention state machine: ask, answer once, refuse re-answers and unknown ids. */
import { expect, test } from 'vitest'
import { answerAttention, askAttention, type AttentionRecord, type AttentionStorePort } from '../../src/attention/attention-core.ts'

function memoryStore(): AttentionStorePort & { records: Map<string, AttentionRecord> } {
  const records = new Map<string, AttentionRecord>()
  return {
    records,
    getAttention: id => records.get(id),
    putAttention: async (record) => { records.set(record.id, record) },
    listAttentions: () => [...records.values()],
  }
}

test('askAttention records a pending attention and answerAttention settles it once', async () => {
  const store = memoryStore()
  const asked = await askAttention(store, { ticketId: 'T-1', dispatchId: 'owner', kind: 'question', question: 'keep enabled?' }, 100)
  expect(asked.status).toBe('pending')
  expect(store.records.get(asked.id)).toMatchObject({ ticketId: 'T-1', question: 'keep enabled?' })
  const answered = await answerAttention(store, asked.id, 'keep it', 200)
  expect(answered).toMatchObject({ status: 'answered', answer: 'keep it', updatedAt: 200 })
  expect(await answerAttention(store, asked.id, 'again', 300)).toBeUndefined()
})

test('answerAttention refuses unknown ids and leaves the record untouched', async () => {
  const store = memoryStore()
  expect(await answerAttention(store, 'att-missing', 'x', 1)).toBeUndefined()
  expect(store.records.size).toBe(0)
})
