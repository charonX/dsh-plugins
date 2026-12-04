/** Unit tests for decoding the pool drag payload. */
import { describe, expect, test } from 'vitest'
import { POOL_DRAG_TYPE, readPoolDragIds } from '../../src/client/board-drag.ts'

function transfer(raw: string | null): DataTransfer {
  return {
    getData: (format: string): string => (format === POOL_DRAG_TYPE ? raw ?? '' : ''),
  } as unknown as DataTransfer
}

describe('readPoolDragIds', () => {
  test('reads a JSON array of string eval ids', () => {
    expect(readPoolDragIds(transfer('["eval-1","eval-2"]'))).toEqual(['eval-1', 'eval-2'])
  })

  test('drops non-string entries instead of rejecting the whole payload', () => {
    expect(readPoolDragIds(transfer('["eval-1",2,null]'))).toEqual(['eval-1'])
  })

  test('returns no ids for malformed JSON', () => {
    expect(readPoolDragIds(transfer('{not json'))).toEqual([])
  })

  test('returns no ids for JSON that is not an array', () => {
    expect(readPoolDragIds(transfer('{"id":"eval-1"}'))).toEqual([])
  })

  test('returns no ids when the pool MIME type is absent', () => {
    expect(readPoolDragIds(transfer(null))).toEqual([])
  })
})
