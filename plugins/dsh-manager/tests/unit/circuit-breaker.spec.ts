import { describe, expect, test } from 'vitest'
import {
  DEFAULT_STEWARD_CIRCUIT_POLICY,
  StewardCircuit,
  normalizeCircuitPolicy,
} from '../../src/steward/circuit-breaker.ts'

const policy = { failureThreshold: 3, cooldownMs: 30_000, maxCooldownMs: 120_000, haltAfter: 8 }

describe('Steward circuit breaker', () => {
  test('starts closed and lets turns run', () => {
    const circuit = new StewardCircuit(policy)
    expect(circuit.snapshot(0)).toEqual({ state: 'closed', consecutiveFailures: 0 })
    expect(circuit.canRun(0)).toBe(true)
  })

  test('opens after the failure threshold and blocks until the cooldown', () => {
    const circuit = new StewardCircuit(policy)
    circuit.recordFailure(1_000, 'quota exhausted')
    circuit.recordFailure(2_000, 'quota exhausted')
    expect(circuit.canRun(3_000)).toBe(true)
    const third = circuit.recordFailure(3_000, 'quota exhausted')
    expect(third.changed).toBe(true)
    expect(third.snapshot).toMatchObject({ state: 'open', consecutiveFailures: 3, retryAt: 33_000 })
    expect(circuit.canRun(32_999)).toBe(false)
  })

  test('probes after cooldown and doubles the next cooldown on another failure', () => {
    const circuit = new StewardCircuit(policy)
    for (let i = 0; i < 3; i += 1) circuit.recordFailure(0, 'boom')
    expect(circuit.snapshot(30_000).state).toBe('half-open')
    expect(circuit.canRun(30_000)).toBe(true)
    const fourth = circuit.recordFailure(30_000, 'boom')
    expect(fourth.snapshot).toMatchObject({ state: 'open', consecutiveFailures: 4, retryAt: 90_000 })
  })

  test('half-open admits exactly one probe at a time', () => {
    const circuit = new StewardCircuit(policy)
    for (let i = 0; i < 3; i += 1) circuit.recordFailure(0, 'boom')
    expect(circuit.beginTurn(30_000)).toBe(true)
    expect(circuit.beginTurn(30_000)).toBe(false)
    circuit.recordFailure(30_000, 'boom')
    expect(circuit.beginTurn(89_999)).toBe(false)
    expect(circuit.beginTurn(90_000)).toBe(true)
    circuit.recordSuccess()
    expect(circuit.snapshot(90_000).state).toBe('closed')
    expect(circuit.beginTurn(90_000)).toBe(true)
  })

  test('halts at haltAfter and only a resume clears it', () => {
    const circuit = new StewardCircuit(policy)
    for (let i = 0; i < 8; i += 1) circuit.recordFailure(i, 'boom')
    expect(circuit.snapshot(0)).toMatchObject({ state: 'halted', consecutiveFailures: 8 })
    expect(circuit.canRun(10_000_000)).toBe(false)
    expect(circuit.resume().changed).toBe(true)
    expect(circuit.canRun(0)).toBe(true)
    expect(circuit.snapshot(0).state).toBe('closed')
  })

  test('a success closes the breaker and clears the failure streak', () => {
    const circuit = new StewardCircuit(policy)
    circuit.recordFailure(0, 'boom')
    circuit.recordFailure(0, 'boom')
    expect(circuit.recordSuccess().changed).toBe(true)
    expect(circuit.snapshot(0)).toEqual({ state: 'closed', consecutiveFailures: 0 })
    expect(circuit.canRun(0)).toBe(true)
  })

  test('normalizes nonsensical policy values into a usable order', () => {
    const normalized = normalizeCircuitPolicy({ failureThreshold: 0, cooldownMs: 1, maxCooldownMs: 5, haltAfter: 1 })
    expect(normalized.failureThreshold).toBe(1)
    expect(normalized.cooldownMs).toBe(1_000)
    expect(normalized.maxCooldownMs).toBe(1_000)
    expect(normalized.haltAfter).toBe(1)
    expect(normalizeCircuitPolicy({})).toEqual(DEFAULT_STEWARD_CIRCUIT_POLICY)
  })
})
