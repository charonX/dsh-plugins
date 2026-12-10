import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { extractScheduleIdsFromMessages } from '../src/schedule-binding.ts'

describe('extractScheduleIdsFromMessages', () => {
  it('extracts schedule id from a single [SCHEDULE REMINDER] message', () => {
    const msg = createUserMessage({
      content: [{
        type: 'text',
        text: [
          '[SCHEDULE REMINDER]',
          'This is a scheduled message from the user',
          'schedule_id_json: "schedule-2ccd5d13-abc9-4d19-92e3-0e30c80691b0"',
          'occurrence_at: 2026-12-10T14:00:00.000Z',
          'reminder_prompt_json: "run daily review"',
        ].join('\n'),
      }],
      source: { kind: 'schedule' } as never,
    })

    expect(extractScheduleIdsFromMessages([msg])).toEqual(['schedule-2ccd5d13-abc9-4d19-92e3-0e30c80691b0'])
  })

  it('extracts all schedule ids from a [SCHEDULE REMINDER BATCH] message', () => {
    const payload = [
      { schedule_id: 'schedule-a', occurrence_at: '2026-12-10T14:00:00.000Z', reminder_prompt: 'first' },
      { schedule_id: 'schedule-b', occurrence_at: '2026-12-10T14:00:00.000Z', reminder_prompt: 'second' },
    ]
    const msg = createUserMessage({
      content: [{
        type: 'text',
        text: [
          '[SCHEDULE REMINDER BATCH]',
          'This is a scheduled message from the user',
          `reminders_json: ${JSON.stringify(payload)}`,
        ].join('\n'),
      }],
      source: { kind: 'schedule' } as never,
    })

    expect(extractScheduleIdsFromMessages([msg])).toEqual(['schedule-a', 'schedule-b'])
  })

  it('ignores non-schedule user messages even if their text mimics reminder framing', () => {
    const spoofed = createUserMessage({
      content: [{
        type: 'text',
        text: '[SCHEDULE REMINDER]\nschedule_id_json: "schedule-spoofed"',
      }],
      source: { kind: 'user' },
    })

    expect(extractScheduleIdsFromMessages([spoofed])).toEqual([])
  })

  it('ignores [SCHEDULE CHANGE] notifications even though they share source.kind=schedule and schedule_id_json', () => {
    const changeNotice = createUserMessage({
      content: [{
        type: 'text',
        text: [
          '[SCHEDULE CHANGE]',
          'A scheduled task involving this session was changed outside this session.',
          'change: updated',
          'schedule_id_json: "schedule-changed-1"',
          'schedule_title_json: "Evening Review"',
        ].join('\n'),
      }],
      source: { kind: 'schedule' } as never,
    })

    expect(extractScheduleIdsFromMessages([changeNotice])).toEqual([])
  })

  it('ignores malformed schedule framing without throwing', () => {
    const malformed = createUserMessage({
      content: [{
        type: 'text',
        text: '[SCHEDULE REMINDER]\nschedule_id_json: {bad json',
      }],
      source: { kind: 'schedule' } as never,
    })

    expect(extractScheduleIdsFromMessages([malformed])).toEqual([])
  })
})
