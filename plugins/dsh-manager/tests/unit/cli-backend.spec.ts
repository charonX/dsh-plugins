/** Unit tests for converged external CLI delegation bridge & slash-command prompt hoisting. */
import { describe, expect, test, vi } from 'vitest'
import {
  buildExternalCliPrompt,
  extractLeadingSlashCommand,
  queryAgentKindOptions,
  resolveExternalAgentsPort,
  runDelegatedCliBackend,
  type CliStreamEvent,
  type ExternalAgentsPort,
} from '../../src/dispatch/cli-backend.ts'

describe('cli-backend delegation', () => {
  test('queryAgentKindOptions marks external CLIs unavailable when external-agents is not installed', async () => {
    const kinds = await queryAgentKindOptions(undefined)
    expect(kinds[0]).toEqual({ kind: 'builtin', command: '', available: true })
    expect(kinds.map(k => k.kind)).toEqual(['builtin', 'claude-code', 'codex', 'agy', 'cursor', 'pi'])
    for (const ext of kinds.slice(1)) {
      expect(ext.available).toBe(false)
      expect(ext.reason).toContain('external-agents')
    }
  })

  test('queryAgentKindOptions delegates to externalAgents.listAgentCatalog and maps cursor + slashCommands', async () => {
    const listAgentCatalog = vi.fn(async () => [
      { id: 'native', command: '', available: true, commands: [] },
      {
        id: 'cursor',
        command: 'agent',
        available: true,
        executablePath: '/Users/test/.local/bin/agent',
        version: '2026.11.22',
        commands: [{ name: 'plan', description: 'Create plan' }],
      },
      {
        id: 'claude-code',
        command: 'claude',
        available: true,
        executablePath: '/opt/homebrew/bin/claude',
        version: '2.1.12',
        commands: [{ name: 'align', description: 'Align boundary', argumentHint: '<topic>' }],
      },
      { id: 'codex', command: 'codex', available: false, reason: 'ENOENT' },
    ])
    const port: ExternalAgentsPort = { listAgentCatalog }

    const kinds = await queryAgentKindOptions(port, { refresh: true })
    expect(listAgentCatalog).toHaveBeenCalledWith({ refresh: true })
    expect(kinds.find(k => k.kind === 'builtin')).toEqual({ kind: 'builtin', command: '', available: true })
    expect(kinds.find(k => k.kind === 'cursor')).toEqual({
      kind: 'cursor',
      command: 'agent',
      available: true,
      executablePath: '/Users/test/.local/bin/agent',
      version: '2026.11.22',
      slashCommands: [{ name: 'plan', description: 'Create plan' }],
    })
    expect(kinds.find(k => k.kind === 'claude-code')?.slashCommands).toEqual([
      { name: 'align', description: 'Align boundary', argumentHint: '<topic>' },
    ])
    expect(kinds.find(k => k.kind === 'codex')).toEqual({
      kind: 'codex',
      command: 'codex',
      available: false,
      reason: 'ENOENT',
    })
  })

  test('queryAgentKindOptions degrades cleanly when catalog call fails', async () => {
    const port: ExternalAgentsPort = {
      listAgentCatalog: vi.fn(async () => { throw new Error('probe boom') }),
    }
    const kinds = await queryAgentKindOptions(port)
    expect(kinds[0]).toEqual({ kind: 'builtin', command: '', available: true })
    expect(kinds.find(k => k.kind === 'cursor')).toMatchObject({
      kind: 'cursor',
      available: false,
      reason: 'probe boom',
    })
  })

  test('resolveExternalAgentsPort reads optional externalAgents service from context', () => {
    expect(resolveExternalAgentsPort(undefined)).toBeUndefined()
    const fakePort: ExternalAgentsPort = {}
    expect(resolveExternalAgentsPort({ get: (key: string) => (key === 'externalAgents' ? fakePort : undefined) })).toBe(fakePort)
  })

  test('runDelegatedCliBackend returns clean failure when external-agents is absent', async () => {
    const outcome = await runDelegatedCliBackend(undefined, {
      kind: 'cursor',
      cwd: '/tmp/worktree',
      prompt: 'Inspect code',
      writable: false,
      signal: new AbortController().signal,
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.output).toContain('external-agents service is unavailable')
  })

  test('runDelegatedCliBackend forwards headless events, captures session id, and passes resumeSessionId', async () => {
    const runHeadlessTurn = vi.fn(async (req) => {
      await req.onEvent?.({ type: 'session', externalSessionId: 'cur-sess-1' })
      await req.onEvent?.({
        type: 'tool_start',
        callId: 'call-1',
        name: 'Edit',
        arguments: JSON.stringify({ file_path: 'src/app.ts' }),
      })
      await req.onEvent?.({ type: 'text_delta', delta: 'Updated ' })
      await req.onEvent?.({ type: 'text_delta', delta: 'src/app.ts' })
      return {
        externalSessionId: 'cur-sess-1',
        finalText: 'Updated src/app.ts',
        terminalConfirmed: true,
      }
    })
    const seen: CliStreamEvent[] = []
    let activities = 0
    const outcome = await runDelegatedCliBackend({ runHeadlessTurn }, {
      kind: 'cursor',
      cwd: '/tmp/worktree',
      prompt: 'Ship fix',
      writable: true,
      model: 'claude-opus-5-5',
      resumeSessionId: 'cur-prev-0',
      signal: new AbortController().signal,
      onActivity: () => { activities += 1 },
      onEvent: (event) => { seen.push(event) },
    })

    expect(runHeadlessTurn).toHaveBeenCalledWith(expect.objectContaining({
      agentId: 'cursor',
      cwd: '/tmp/worktree',
      prompt: 'Ship fix',
      writable: true,
      model: 'claude-opus-5-5',
      resumeSessionId: 'cur-prev-0',
    }))
    expect(outcome).toEqual({
      ok: true,
      output: 'Updated src/app.ts',
      externalSessionId: 'cur-sess-1',
    })
    expect(activities).toBe(4)
    expect(seen).toEqual([
      { type: 'init', externalSessionId: 'cur-sess-1' },
      {
        type: 'progress',
        message: 'tool: Edit: src/app.ts',
        activity: { category: 'file', toolName: 'Edit', target: 'src/app.ts' },
      },
      { type: 'text_delta', delta: 'Updated ' },
      { type: 'text_delta', delta: 'src/app.ts' },
      { type: 'result', ok: true, output: 'Updated src/app.ts', externalSessionId: 'cur-sess-1' },
    ])
  })

  test('runDelegatedCliBackend retries fresh once when resumeSessionId is rejected before any output', async () => {
    const calls: Array<{ resumeSessionId?: string }> = []
    const runHeadlessTurn = vi.fn(async (req) => {
      calls.push({ resumeSessionId: req.resumeSessionId })
      if (req.resumeSessionId !== undefined) {
        return { finalText: '', terminalConfirmed: false, resumeRejected: true, error: 'session not found' }
      }
      await req.onEvent?.({ type: 'session', externalSessionId: 'fresh-sess-2' })
      return { externalSessionId: 'fresh-sess-2', finalText: 'Recovered fresh', terminalConfirmed: true }
    })

    const outcome = await runDelegatedCliBackend({ runHeadlessTurn }, {
      kind: 'claude-code',
      cwd: '/tmp/worktree',
      prompt: 'Rework task',
      writable: true,
      resumeSessionId: 'expired-sess-1',
      signal: new AbortController().signal,
    })

    expect(calls).toEqual([
      { resumeSessionId: 'expired-sess-1' },
      { resumeSessionId: undefined },
    ])
    expect(outcome).toEqual({
      ok: true,
      output: 'Recovered fresh',
      externalSessionId: 'fresh-sess-2',
    })
  })

  test('extractLeadingSlashCommand & buildExternalCliPrompt hoist /commands to byte 0 without matching file paths', () => {
    expect(extractLeadingSlashCommand('  /gsd:plan auth refactor\nKeep API compatible')).toEqual({
      commandLine: '/gsd:plan auth refactor',
      remainder: 'Keep API compatible',
    })
    expect(extractLeadingSlashCommand('/Users/zhanglei/project/file.ts')).toBeUndefined()
    expect(extractLeadingSlashCommand('Fix bug cleanly')).toBeUndefined()

    const prompt = buildExternalCliPrompt({
      candidates: ['  /review src/app.ts\nFocus on error paths', '/fallback', 'Title'],
      bodyLines: [
        'Ticket T-1: Audit.',
        'Mandate scope: Check error paths (strength strict).',
        undefined,
        'Work directly in the git worktree at /tmp/wt.',
      ],
    })
    expect(prompt.startsWith('/review src/app.ts\n\nContext:\nFocus on error paths\nTicket T-1: Audit.')).toBe(true)
    expect(prompt).toContain('Work directly in the git worktree at /tmp/wt.')

    const plain = buildExternalCliPrompt({
      candidates: ['/Users/dev/repo/main.ts', 'Normal instruction'],
      bodyLines: ['Ticket T-2: Plain.', 'Done.'],
    })
    expect(plain).toBe('Ticket T-2: Plain.\nDone.')
  })
})
