import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import {
  AgyAdapter,
  ClaudeCodeAdapter,
  CodexAdapter,
  CursorAdapter,
  ExternalResumeRejectedError,
  type ExternalSteerHandler,
  PiAdapter,
  ResumeRejectedError,
  acquirePiSessionLock,
  buildAcpPromptBlocks,
  buildClaudeControlResponse,
  buildClaudeRunArgs,
  buildClaudeStreamUserMessage,
  buildCodexRunArgs,
  buildExternalSubprocessEnv,
  buildGuiFallbackPath,
  buildPiExtensionDialogResponse,
  buildPiRunArgs,
  buildSanitizedChildEnv,
  checkClaudeRootSudoPreflight,
  diagnoseSpawnError,
  extractAcpAvailableCommands,
  extractAcpUsageEvent,
  extractReasoningFromSessionResponse,
  isBackgroundCapableTool,
  isInternalClaudeCodeEnvKey,
  normalizeModelList,
  parseCursorAuthStatus,
  parseCursorListModelsOutput,
  parseCursorModelId,
  parseClaudeInitResponse,
  parseClaudeLine,
  parseCodexLine,
  parsePiCommandsResponse,
  parsePiLine,
  parsePiListModelsOutput,
  parsePiListModelsWithContext,
  prepareCodexTaskHome,
  renderCodexMcpConfigBlock,
  resolveAgentExecutable,
  resolveCursorModelAndEffort,
  sanitizeExternalCliEnv,
  stripPiToolCallMarkup,
} from '../src/adapters/index.ts'
import { classifyAcpMcpPermission } from '../src/adapters/acp-base.ts'
import { deliverableText, resolveClaudeAllowedMcpTools, type ClaudeParseState } from '../src/adapters/claude.ts'
import type { PiParseState } from '../src/adapters/pi.ts'
import type { CodexParseState } from '../src/adapters/codex.ts'

describe('external agent stream parsers and probes', () => {
  it('parses claude stream-json deltas, tool use, tool result, and terminal result', () => {
    const state: ClaudeParseState = { sawStreamDeltas: false, lastText: '' }
    expect(parseClaudeLine(JSON.stringify({ type: 'system', session_id: 'cl-1' }), state)).toEqual([
      { type: 'session', externalSessionId: 'cl-1' },
    ])
    expect(parseClaudeLine(JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan...' } },
    }), state)).toEqual([{ type: 'thinking_delta', delta: 'plan...' }])
    expect(parseClaudeLine(JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'tc-1', name: 'Bash', input: { command: 'ls' } }],
      },
    }), state)).toEqual([
      { type: 'tool_start', callId: 'tc-1', name: 'Bash', arguments: '{"command":"ls"}' },
    ])
    expect(parseClaudeLine(JSON.stringify({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok', is_error: false }],
      },
    }), state)).toEqual([
      { type: 'tool_result', callId: 'tc-1', content: 'ok', isError: false },
    ])
    expect(parseClaudeLine(JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done!' } },
    }), state)).toEqual([{ type: 'text_delta', delta: 'Done!' }])
    expect(deliverableText(state)).toBe('Done!')
  })

  it('parses pi --list-models and --mode json events', () => {
    const models = parsePiListModelsOutput([
      'provider  model                          context  max-out  thinking  images',
      'magpie    deepseek/deepseek-flash        1.0M     393.2K   yes       yes',
      'workbuddy deepseek-v4.1-flash            1M       128K     yes       yes',
    ].join('\n'))
    expect(models).toEqual([
      { id: 'magpie/deepseek/deepseek-flash', name: 'magpie/deepseek/deepseek-flash' },
      { id: 'workbuddy/deepseek-v4.1-flash', name: 'workbuddy/deepseek-v4.1-flash' },
    ])

    const state: PiParseState = { sawStreamDeltas: false, lastText: '' }
    expect(parsePiLine(JSON.stringify({ type: 'session', id: 'pi-42' }), state)).toEqual([
      { type: 'session', externalSessionId: 'pi-42' },
    ])
    expect(parsePiLine(JSON.stringify({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'hello' },
    }), state)).toEqual([{ type: 'text_delta', delta: 'hello' }])
    expect(parsePiLine(JSON.stringify({
      type: 'tool_execution_start',
      toolCallId: 'p1',
      toolName: 'read',
      args: { path: 'README.md' },
    }), state)).toEqual([
      { type: 'tool_start', callId: 'p1', name: 'read', arguments: '{"path":"README.md"}' },
    ])
    expect(parsePiLine(JSON.stringify({
      type: 'tool_execution_end',
      toolCallId: 'p1',
      result: 'file body',
      isError: false,
    }), state)).toEqual([
      { type: 'tool_result', callId: 'p1', content: 'file body', isError: false },
    ])
  })

  it('parses codex --json records and reports missing CLI gracefully', async () => {
    const state: CodexParseState = { lastText: '' }
    expect(parseCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 'cdx-9' }), state)).toEqual([
      { type: 'session', externalSessionId: 'cdx-9' },
    ])
    expect(parseCodexLine(JSON.stringify({
      type: 'item.started',
      item: { id: 'cmd-1', type: 'command_execution', command: 'pnpm test' },
    }), state)).toEqual([
      { type: 'tool_start', callId: 'cmd-1', name: 'command_execution', arguments: '{"command":"pnpm test"}' },
    ])
    expect(parseCodexLine(JSON.stringify({
      type: 'item.completed',
      item: { id: 'cmd-1', type: 'command_execution', aggregated_output: 'pass', exit_code: 0 },
    }), state)).toEqual([
      { type: 'tool_result', callId: 'cmd-1', content: 'pass', isError: false },
    ])

    const fakeSubprocess = {
      resolveExecutable: async () => {
        throw new Error('ENOENT: codex not found')
      },
    } as unknown as SubprocessRuntime
    const codex = new CodexAdapter()
    const probed = await codex.probe(fakeSubprocess)
    expect(probed.available).toBe(false)
    expect(probed.reason).toContain('ENOENT')
    expect(probed.models.some(m => m.id === 'default')).toBe(true)
    expect(probed.reasoning?.efforts.map(effort => effort.id)).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(probed.commands).toEqual([])
  })

  it('extracts ACP thought levels and forwards reasoning effort to each CLI', () => {
    expect(extractReasoningFromSessionResponse({
      configOptions: [
        { id: 'model', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
        {
          id: 'thought_level',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'high', name: 'High', description: 'Deepest reasoning' },
          ],
        },
      ],
    })).toEqual({
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High', description: 'Deepest reasoning' },
      ],
    })
    expect(extractReasoningFromSessionResponse({ configOptions: [] })).toBeUndefined()
    expect(extractReasoningFromSessionResponse({})).toBeUndefined()

    expect(buildClaudeRunArgs({ model: 'sonnet', reasoningEffort: 'high' }, 'acceptEdits')).toEqual([
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--replay-user-messages',
      '--permission-mode', 'acceptEdits',
      '--permission-prompt-tool', 'stdio',
      '--disallowedTools', 'AskUserQuestion',
      '--model', 'sonnet',
      '--effort', 'high',
    ])
    expect(buildPiRunArgs({ model: 'magpie/deepseek/deepseek-flash', reasoningEffort: 'xhigh' })).toEqual([
      '--mode', 'json', '--print',
      '--model', 'magpie/deepseek/deepseek-flash',
      '--thinking', 'xhigh',
    ])
    expect(buildPiRunArgs({ model: 'default', permissionMode: 'read-only' })).toEqual([
      '--mode', 'json', '--print',
      '--tools', 'read,grep,find,ls',
    ])
    expect(buildCodexRunArgs()).toEqual(['app-server', '--listen', 'stdio://'])
  })

  it('extracts slash commands from Antigravity ACP, Claude initialize, and Pi RPC responses', () => {
    expect(extractAcpAvailableCommands({
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: '/plan', description: 'Plan carefully before coding' },
        { name: 'boost', description: 'Invoke boost orchestrator', input: { hint: '<task>' } },
      ],
    })).toEqual([
      { name: 'plan', description: 'Plan carefully before coding', source: 'acp' },
      { name: 'boost', description: 'Invoke boost orchestrator', argumentHint: '<task>', source: 'acp' },
    ])

    expect(parseClaudeInitResponse({
      type: 'control_response',
      response: {
        subtype: 'success',
        response: {
          commands: [
            { name: 'code-review', description: 'Review diff', argumentHint: '[--fix]', builtin: true },
            { name: 'code-review', description: 'duplicate ignored', builtin: true },
          ],
          models: [
            { value: 'default', displayName: 'Default (recommended)' },
            { value: 'sonnet', displayName: 'Claude Sonnet 4.6' },
          ],
        },
      },
    })).toEqual({
      commands: [
        { name: 'code-review', description: 'Review diff', argumentHint: '[--fix]', source: 'builtin' },
      ],
      models: [
        { id: 'default', name: 'Default (recommended)' },
        { id: 'sonnet', name: 'Claude Sonnet 4.6' },
      ],
    })

    expect(parsePiCommandsResponse({
      type: 'response',
      command: 'get_commands',
      success: true,
      data: {
        commands: [
          { name: 'mcp', description: 'Manage MCP servers', source: 'extension' },
          { name: 'skill:code-review', description: 'Review changes', source: 'skill' },
        ],
      },
    })).toEqual([
      { name: 'mcp', description: 'Manage MCP servers', source: 'extension' },
      { name: 'skill:code-review', description: 'Review changes', source: 'skill' },
    ])
  })

  it('disambiguates duplicate model display names while keeping unique ids', () => {
    const models = normalizeModelList([
      { id: 'default', name: 'Default (recommended)' },
      { id: 'opus', name: 'group/group[1m]' },
      { id: 'sonnet', name: 'group/group[1m]' },
      { id: 'haiku', name: 'group/group[1m]' },
      { id: 'group/group[1m]', name: 'group/group[1m]' },
    ])
    expect(models).toEqual([
      { id: 'default', name: 'Default (recommended)' },
      { id: 'opus', name: 'group/group[1m] (opus)' },
      { id: 'sonnet', name: 'group/group[1m] (sonnet)' },
      { id: 'haiku', name: 'group/group[1m] (haiku)' },
      { id: 'group/group[1m]', name: 'group/group[1m]' },
    ])
  })

  it('parses claude subagent task lifecycle, isolates child text, and parses usage + contextWindow', () => {
    const state: ClaudeParseState = { sawStreamDeltas: false, lastText: '' }

    expect(parseClaudeLine(JSON.stringify({
      type: 'system',
      subtype: 'task_started',
      task_id: 'task-1',
      tool_use_id: 'tu-agent-1',
      description: 'Explore codebase',
      subagent_type: 'Explore',
      is_backgrounded: false,
    }), state)).toEqual([
      {
        type: 'task_started',
        taskId: 'task-1',
        toolUseId: 'tu-agent-1',
        description: 'Explore codebase',
        subagentType: 'Explore',
        isBackgrounded: false,
      },
    ])

    expect(parseClaudeLine(JSON.stringify({
      type: 'assistant',
      parent_tool_use_id: 'tu-agent-1',
      message: {
        content: [
          { type: 'text', text: 'internal child prose' },
          { type: 'tool_use', id: 'child-tu-1', name: 'Grep', input: { pattern: 'foo' } },
        ],
      },
    }), state)).toEqual([
      {
        type: 'task_progress',
        taskId: 'tu-agent-1',
        toolUseId: 'tu-agent-1',
        lastToolName: 'Grep',
      },
    ])
    expect(deliverableText(state)).toBe('')

    expect(parseClaudeLine(JSON.stringify({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'task-1',
      tool_use_id: 'tu-agent-1',
      description: 'Explore codebase',
      last_tool_name: 'Read',
      summary: 'Reading adapter files',
      usage: { total_tokens: 1500, tool_uses: 3, duration_ms: 4200 },
    }), state)).toEqual([
      {
        type: 'task_progress',
        taskId: 'task-1',
        toolUseId: 'tu-agent-1',
        description: 'Explore codebase',
        lastToolName: 'Read',
        summary: 'Reading adapter files',
        totalTokens: 1500,
        toolUses: 3,
        durationMs: 4200,
      },
    ])

    expect(parseClaudeLine(JSON.stringify({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'task-1',
      tool_use_id: 'tu-agent-1',
      status: 'completed',
      summary: 'Found 3 files',
      usage: { total_tokens: 2100, tool_uses: 4, duration_ms: 5100 },
    }), state)).toEqual([
      {
        type: 'task_completed',
        taskId: 'task-1',
        toolUseId: 'tu-agent-1',
        status: 'completed',
        summary: 'Found 3 files',
        totalTokens: 2100,
        toolUses: 4,
        durationMs: 5100,
      },
    ])

    expect(parseClaudeLine(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Final summary',
      usage: {
        input_tokens: 420,
        output_tokens: 180,
        cache_read_input_tokens: 1200,
        cache_creation_input_tokens: 300,
      },
      modelUsage: {
        'claude-sonnet': {
          inputTokens: 420,
          outputTokens: 180,
          cacheReadInputTokens: 1200,
          cacheCreationInputTokens: 300,
          contextWindow: 200_000,
        },
      },
    }), state)).toEqual([
      {
        type: 'usage',
        inputTokens: 420,
        outputTokens: 180,
        cacheReadTokens: 1200,
        cacheWriteTokens: 300,
        contextWindow: 200_000,
        isTurnTotal: true,
      },
    ])

    expect(buildClaudeRunArgs({ model: 'sonnet' }, 'acceptEdits', true)).toContain('--input-format')
    const streamMsg = JSON.parse(buildClaudeStreamUserMessage('Inspect this UI', [{
      mediaType: 'image/png',
      base64: 'AQID',
    }])) as { type: string; message: { content: Array<{ type: string }> } }
    expect(streamMsg.type).toBe('user')
    expect(streamMsg.message.content.map(c => c.type)).toEqual(['text', 'image'])
  })

  it('parses ACP usage updates, Codex turn.completed usage, Pi context windows, and image inputs', () => {
    expect(extractAcpUsageEvent({ sessionUpdate: 'usage_update', used: 12_500, size: 1_000_000 })).toEqual({
      type: 'usage',
      inputTokens: 12_500,
      outputTokens: 0,
      contextUsedTokens: 12_500,
      contextWindow: 1_000_000,
    })

    expect(buildAcpPromptBlocks('See screenshot', [{
      mediaType: 'image/jpeg',
      base64: 'AAAA',
      hostPath: '/tmp/shot.jpg',
    }], true)).toEqual([
      { type: 'text', text: 'See screenshot' },
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg', uri: 'file:///tmp/shot.jpg' },
    ])

    const codexState: CodexParseState = { lastText: '' }
    expect(parseCodexLine(JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 150 },
    }), codexState)).toEqual([
      {
        type: 'usage',
        inputTokens: 600,
        cacheReadTokens: 400,
        outputTokens: 150,
        isTurnTotal: true,
      },
    ])
    expect(buildCodexRunArgs()).toEqual(['app-server', '--listen', 'stdio://'])

    const piModels = parsePiListModelsWithContext([
      'provider  model                    context  max-out  thinking  images',
      'magpie    deepseek/deepseek-flash  1.0M     393.2K   yes       yes',
      'workbuddy hy3                      192K     128K     yes       yes',
    ].join('\n'))
    expect(piModels.modelContextWindows).toEqual({
      'magpie/deepseek/deepseek-flash': 1_000_000,
      'workbuddy/hy3': 192_000,
    })

    const piState: PiParseState = { sawStreamDeltas: false, lastText: '' }
    expect(parsePiLine(JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Done' }],
        usage: { input: 310, output: 90, cacheRead: 500, cacheWrite: 0 },
      },
    }), piState)).toEqual([
      { type: 'text', text: 'Done' },
      { type: 'usage', inputTokens: 310, outputTokens: 90, cacheReadTokens: 500, cacheWriteTokens: 0 },
    ])
  })

  it('ignores historical ACP session/update notifications replayed during session/load', async () => {
    const clientToAgent = new PassThrough()
    const agentToClient = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      doneResolve = r
    })

    let buf = ''
    clientToAgent.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line !== '') {
          const msg = JSON.parse(line) as { id?: number | string; method?: string }
          if (msg.method === 'initialize') {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } },
            })}\n`)
          } else if (msg.method === 'session/load') {
            // Per ACP spec, session/load replays prior turns via session/update before returning.
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-1',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Previous turn answer' } },
              },
            })}\n`)
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-1',
                update: { sessionUpdate: 'tool_call', toolCallId: 'old-call-1', title: 'Old read_file', kind: 'read' },
              },
            })}\n`)
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/set_mode') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/prompt') {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-1',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fresh turn answer' } },
              },
            })}\n`)
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
          }
        }
        nl = buf.indexOf('\n')
      }
    })

    clientToAgent.once('finish', () => {
      agentToClient.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })

    const fakeHandle = {
      stdin: clientToAgent,
      stdout: agentToClient,
      done,
      terminate: async () => {
        agentToClient.end()
        doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
      },
    } as unknown as SubprocessHandle
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => fakeHandle,
    } as unknown as SubprocessRuntime

    const adapter = new AgyAdapter()
    const observed: Array<{ type: string; delta?: string; callId?: string }> = []
    const outcome = await adapter.runTurn(fakeSubprocess, {
      prompt: 'Latest question',
      cwd: '/tmp',
      model: 'default',
      externalSessionId: 'acp-sess-1',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: (event) => {
        observed.push(event as { type: string; delta?: string; callId?: string })
      },
    })

    expect(outcome.finalText).toBe('Fresh turn answer')
    expect(observed.filter(e => e.type === 'tool_start')).toEqual([])
    expect(observed.filter(e => e.type === 'text_delta').map(e => e.delta).join('')).toBe('Fresh turn answer')
  })

  it('keeps pooled agy ACP subprocesses alive for background run_command tasks, drains reactive wakeup, and auto-destroys on idle', async () => {
    const spawns: Array<{ terminated: boolean; stdinEnded: boolean; prompts: string[]; sessionCount: number }> = []
    let notifyControl!: { emitUpdate: (sid: string, update: Record<string, unknown>) => void }

    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => {
        const clientToAgent = new PassThrough()
        const agentToClient = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
          doneResolve = r
        })
        const tracker = { terminated: false, stdinEnded: false, prompts: [] as string[], sessionCount: 0 }
        spawns.push(tracker)
        const currentSid = `acp-pooled-${spawns.length}`

        notifyControl = {
          emitUpdate: (sid, update) => {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { sessionId: sid, update },
            })}\n`)
          },
        }

        let buf = ''
        clientToAgent.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line !== '') {
              const msg = JSON.parse(line) as { id?: number | string; method?: string; params?: { prompt?: Array<{ text?: string }> } }
              if (msg.method === 'initialize') {
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
              } else if (msg.method === 'session/new') {
                tracker.sessionCount += 1
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: currentSid } })}\n`)
              } else if (msg.method === 'session/set_mode') {
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
              } else if (msg.method === 'session/prompt') {
                const promptText = msg.params?.prompt?.[0]?.text ?? ''
                tracker.prompts.push(promptText)
                if (tracker.prompts.length === 1) {
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: currentSid,
                      update: {
                        sessionUpdate: 'tool_call',
                        toolCallId: 'bg-call-1',
                        name: 'run_command',
                        args: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 500 },
                        status: 'in_progress',
                        kind: 'execute',
                        title: 'pnpm test',
                        rawInput: { CommandLine: 'pnpm test', WaitMsBeforeAsync: 500 },
                      },
                    },
                  })}\n`)
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: { sessionId: currentSid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'STARTED_BG' } } },
                  })}\n`)
                } else {
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: { sessionId: currentSid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FOLLOWUP_OK' } } },
                  })}\n`)
                }
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
              }
            }
            nl = buf.indexOf('\n')
          }
        })

        clientToAgent.once('finish', () => {
          tracker.stdinEnded = true
          agentToClient.end()
          doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
        })

        return {
          stdin: clientToAgent,
          stdout: agentToClient,
          done,
          terminate: async () => {
            tracker.terminated = true
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: 'SIGTERM', stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const adapter = new AgyAdapter([], {
      idleTtlMs: 80,
      postBgIdleTtlMs: 60,
      wakeupGraceMs: 80,
      wakeupQuiescenceMs: 40,
    })

    const asyncSeen: string[] = []
    const unsub = adapter.subscribeBackground('dsh-sess-1', (evt) => {
      asyncSeen.push(evt.type)
    })

    const turn1Events: Array<{ type: string; toolName?: string }> = []
    const out1 = await adapter.runTurn(fakeSubprocess, {
      prompt: 'Run tests',
      cwd: '/tmp',
      dshSessionId: 'dsh-sess-1',
      model: 'default',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: (e) => {
        turn1Events.push(e as { type: string; toolName?: string })
      },
    })

    expect(out1.finalText).toBe('STARTED_BG')
    expect(out1.pendingToolCallIds).toEqual(['bg-call-1'])
    expect(turn1Events.find(e => e.type === 'tool_start')?.toolName).toBe('run_command')
    // Pooled subprocess MUST stay alive because bg-call-1 is still in_progress.
    expect(spawns).toHaveLength(1)
    expect(spawns[0]!.stdinEnded).toBe(false)

    // Warm follow-up reuses the exact same pooled subprocess without respawning.
    const outFollow = await adapter.runTurn(fakeSubprocess, {
      prompt: 'Quick status?',
      cwd: '/tmp',
      dshSessionId: 'dsh-sess-1',
      model: 'default',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
    })
    expect(outFollow.finalText).toBe('FOLLOWUP_OK')
    expect(outFollow.pendingToolCallIds).toEqual(['bg-call-1'])
    expect(spawns).toHaveLength(1)

    // Background command finishes post-PromptResponse, followed by reactive wakeup prose.
    notifyControl.emitUpdate('acp-pooled-1', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-call-1',
      name: 'run_command',
      status: 'completed',
      kind: 'execute',
      title: 'pnpm test',
      rawOutput: { output: '24 passed', exit_code: 0 },
    })
    notifyControl.emitUpdate('acp-pooled-1', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'All tests passed (24 passed).' },
    })

    await new Promise(r => setTimeout(r, 20))
    expect(asyncSeen).toContain('tool_result')
    expect(asyncSeen).toContain('wakeup_ready')

    const wakeupEvents: Array<{ type: string; content?: string; delta?: string }> = []
    const outWakeup = await adapter.drainWakeupTurn('dsh-sess-1', new AbortController().signal, (e) => {
      wakeupEvents.push(e as { type: string; content?: string; delta?: string })
    })
    expect(outWakeup.finalText).toBe('All tests passed (24 passed).')
    expect(outWakeup.pendingToolCallIds).toBeUndefined()
    expect(wakeupEvents.some(e => e.type === 'tool_result' && e.content?.includes('24 passed'))).toBe(true)

    // Once background work and reactive wakeup settle, postBgIdleTtlMs auto-closes the ACP child.
    await new Promise(r => setTimeout(r, 120))
    expect(spawns[0]!.stdinEnded || spawns[0]!.terminated).toBe(true)
    unsub()
    await adapter.dispose()
  })

  it('settles non-background ACP tools at session/prompt end even if tool_call_update is omitted, and handles terminal tool_call frames', async () => {
    const spawns: Array<{ stdinEnded: boolean; terminated: boolean }> = []
    let notifyControl!: { emitUpdate: (sid: string, update: Record<string, unknown>) => void }

    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => {
        const clientToAgent = new PassThrough()
        const agentToClient = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
          doneResolve = r
        })
        const tracker = { stdinEnded: false, terminated: false }
        spawns.push(tracker)

        notifyControl = {
          emitUpdate: (sid, update) => {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { sessionId: sid, update },
            })}\n`)
          },
        }

        let buf = ''
        clientToAgent.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line !== '') {
              const msg = JSON.parse(line) as { id?: number | string; method?: string }
              if (msg.method === 'initialize') {
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
              } else if (msg.method === 'session/new') {
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-nonbg-1' } })}\n`)
              } else if (msg.method === 'session/set_mode') {
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
              } else if (msg.method === 'session/prompt') {
                // Non-background tools that omit tool_call_update(completed) before end_turn.
                agentToClient.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'acp-nonbg-1',
                    update: {
                      sessionUpdate: 'tool_call',
                      toolCallId: 'read-dropped-1',
                      name: 'read_file',
                      status: 'in_progress',
                      kind: 'read',
                      title: 'File skills/do/SKILL.md',
                      rawInput: { Path: 'skills/do/SKILL.md' },
                    },
                  },
                })}\n`)
                agentToClient.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'acp-nonbg-1',
                    update: {
                      sessionUpdate: 'tool_call',
                      toolCallId: 'task-dropped-1',
                      name: 'manage_task',
                      status: 'in_progress',
                      kind: 'other',
                      title: 'Run manage_task',
                      rawInput: { Action: 'status', TaskId: 't-1' },
                    },
                  },
                })}\n`)
                // Single-shot tool_call already carrying completed status.
                agentToClient.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'acp-nonbg-1',
                    update: {
                      sessionUpdate: 'tool_call',
                      toolCallId: 'edit-oneshot-1',
                      name: 'edit_file',
                      status: 'completed',
                      kind: 'edit',
                      title: 'Edit file',
                      rawInput: { Path: 'a.ts' },
                    },
                  },
                })}\n`)
                agentToClient.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: { sessionId: 'acp-nonbg-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All done.' } } },
                })}\n`)
                agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
              }
            }
            nl = buf.indexOf('\n')
          }
        })

        clientToAgent.once('finish', () => {
          tracker.stdinEnded = true
          agentToClient.end()
          doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
        })

        return {
          stdin: clientToAgent,
          stdout: agentToClient,
          done,
          terminate: async () => {
            tracker.terminated = true
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: 'SIGTERM', stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const adapter = new AgyAdapter([], { idleTtlMs: 60 })
    const asyncEvents: string[] = []
    const unsub = adapter.subscribeBackground('dsh-nonbg-1', evt => { asyncEvents.push(evt.type) })
    const seenEvents: Array<{ type: string; callId?: string }> = []
    const out = await adapter.runTurn(fakeSubprocess, {
      prompt: 'Read and finish',
      cwd: '/tmp',
      dshSessionId: 'dsh-nonbg-1',
      model: 'default',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: (e) => {
        seenEvents.push(e as { type: string; callId?: string })
      },
    })

    expect(out.finalText).toBe('All done.')
    expect(out.pendingToolCallIds).toBeUndefined()
    expect(seenEvents.some(e => e.type === 'tool_result' && e.callId === 'edit-oneshot-1')).toBe(true)

    // Stale in_progress update after turn-end settlement must be ignored and must not block idle close.
    notifyControl.emitUpdate('acp-nonbg-1', {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'read-dropped-1',
      status: 'in_progress',
      title: 'stale progress',
    })
    await new Promise(r => setTimeout(r, 20))
    expect(asyncEvents).toEqual([])

    expect(isBackgroundCapableTool({ name: 'run_command', toolName: '   ', arguments: 'null' })).toBe(true)
    expect(isBackgroundCapableTool({ name: 'read_file', toolName: '   ', arguments: 'null' })).toBe(false)

    await new Promise(r => setTimeout(r, 100))
    expect(spawns[0]!.stdinEnded || spawns[0]!.terminated).toBe(true)
    unsub()
    await adapter.dispose()
  })

  it('forwards bridged MCP server config to ACP, Claude, Pi, and Codex and approves dsh-manager MCP permissions', async () => {
    const serverCfg = {
      name: 'dsh-manager',
      url: 'http://127.0.0.1:41234/mcp',
      headers: { Authorization: 'Bearer tok-1', 'X-Dsh-Session-Id': 's-1' },
      tools: [{
        name: 'steward_spawn_session',
        description: 'Spawn session',
        inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } },
      }],
    } as const

    expect(buildClaudeRunArgs({ model: 'sonnet' }, 'acceptEdits', false, '/tmp/mcp.json', ['mcp__dsh-manager__*'])).toEqual([
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--replay-user-messages',
      '--permission-mode', 'acceptEdits',
      '--permission-prompt-tool', 'stdio',
      '--disallowedTools', 'AskUserQuestion',
      '--strict-mcp-config',
      '--mcp-config', '/tmp/mcp.json',
      '--allowedTools', 'mcp__dsh-manager__*',
      '--model', 'sonnet',
    ])
    expect(buildPiRunArgs({ model: 'default' }, false, ['/tmp/ext.mjs'])).toEqual([
      '--mode', 'json', '--print', '-e', '/tmp/ext.mjs',
    ])
    expect(buildCodexRunArgs()).toEqual(['app-server', '--listen', 'stdio://'])
    const codexMcp = renderCodexMcpConfigBlock([serverCfg])
    expect(codexMcp.block).toContain('bearer_token_env_var = "DSH_CODEX_MCP_BEARER_0"')
    expect(codexMcp.block).not.toContain('tok-1')
    expect(codexMcp.env.DSH_CODEX_MCP_BEARER_0).toBe('tok-1')

    const clientToAgent = new PassThrough()
    const agentToClient = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      doneResolve = r
    })
    let receivedMcpServers: unknown
    let permissionOutcome: unknown
    let promptReqId: number | string | undefined

    let buf = ''
    clientToAgent.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line !== '') {
          const msg = JSON.parse(line) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }
          if (msg.method === 'initialize') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
          } else if (msg.method === 'session/load') {
            receivedMcpServers = msg.params?.mcpServers
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/set_mode') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/prompt') {
            promptReqId = msg.id
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: 901,
              method: 'session/request_permission',
              params: {
                sessionId: 'acp-mcp-1',
                toolCall: {
                  toolCallId: 'tc-mgr-1',
                  kind: 'other',
                  title: 'mcp_dsh-manager_steward_spawn_session',
                },
                options: [
                  { optionId: 'allow-1', kind: 'allow_once', name: 'Allow' },
                  { optionId: 'deny-1', kind: 'reject_once', name: 'Deny' },
                ],
              },
            })}\n`)
          } else if (msg.id === 901) {
            permissionOutcome = (msg.result as { outcome?: unknown })?.outcome
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } })}\n`)
          }
        }
        nl = buf.indexOf('\n')
      }
    })
    clientToAgent.once('finish', () => {
      agentToClient.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })

    const fakeHandle = {
      stdin: clientToAgent,
      stdout: agentToClient,
      done,
      terminate: async () => {
        agentToClient.end()
        doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
      },
    } as unknown as SubprocessHandle
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => fakeHandle,
    } as unknown as SubprocessRuntime

    const adapter = new AgyAdapter()
    await adapter.runTurn(fakeSubprocess, {
      prompt: 'Create a manager ticket',
      cwd: '/tmp',
      model: 'default',
      externalSessionId: 'acp-mcp-1',
      permissionMode: 'accept-edits',
      permissionPolicy: 'allow',
      mcpServers: [serverCfg],
      signal: new AbortController().signal,
      onEvent: () => {},
    })

    expect(receivedMcpServers).toEqual([{
      type: 'http',
      name: 'dsh-manager',
      url: 'http://127.0.0.1:41234/mcp',
      headers: [
        { name: 'Authorization', value: 'Bearer tok-1' },
        { name: 'X-Dsh-Session-Id', value: 's-1' },
      ],
    }])
    expect(permissionOutcome).toEqual({ outcome: 'selected', optionId: 'allow-1' })

    // Claude plan mode restricts MCP to read-only steward and schedule tools.
    expect(resolveClaudeAllowedMcpTools('plan', 'allow', [serverCfg])).toEqual([
      'mcp__dsh-manager__steward_main_status',
      'mcp__dsh-manager__steward_session_list',
      'mcp__dsh-manager__steward_memory_read',
      'mcp__dsh-manager__steward_memory_search',
      'mcp__dsh-manager__schedule_list',
      'mcp__dsh-manager__schedule_view',
    ])
    expect(resolveClaudeAllowedMcpTools('acceptEdits', 'allow', [serverCfg])).toEqual([
      'mcp__dsh-manager__*',
    ])
    expect(resolveClaudeAllowedMcpTools('plan', 'reject', [serverCfg])).toBeUndefined()
  })

  it('classifies schedule_* bridged tools as read-only only for list/view', () => {
    const serverCfg = {
      name: 'dsh-manager',
      url: 'http://127.0.0.1:41234/mcp',
      headers: { Authorization: 'Bearer tok-1' },
    } as const
    const bridged = (name: string) =>
      classifyAcpMcpPermission({ name, title: name } as never, [serverCfg])
    expect(bridged('mcp__dsh-manager__schedule_list')).toMatchObject({ isBridgedMcp: true, isReadOnlyBridgedMcp: true })
    expect(bridged('mcp__dsh-manager__schedule_view')).toMatchObject({ isBridgedMcp: true, isReadOnlyBridgedMcp: true })
    expect(bridged('mcp__dsh-manager__schedule_create')).toMatchObject({ isBridgedMcp: true, isReadOnlyBridgedMcp: false })
    expect(bridged('mcp__dsh-manager__schedule_edit')).toMatchObject({ isBridgedMcp: true, isReadOnlyBridgedMcp: false })
  })

  it('allows read-only steward_session_list and denies mutating steward tools in Agy plan mode', async () => {
    const serverCfg = {
      name: 'dsh-manager',
      url: 'http://127.0.0.1:41234/mcp',
      headers: { Authorization: 'Bearer tok-1' },
      tools: [],
    } as const
    const clientToAgent = new PassThrough()
    const agentToClient = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      doneResolve = r
    })
    const outcomes: Record<string, unknown> = {}
    let promptReqId: number | string | undefined
    let buf = ''
    clientToAgent.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line !== '') {
          const msg = JSON.parse(line) as { id?: number | string; method?: string; result?: unknown }
          if (msg.method === 'initialize') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
          } else if (msg.method === 'session/load' || msg.method === 'session/set_mode') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/prompt') {
            promptReqId = msg.id
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: 910,
              method: 'session/request_permission',
              params: {
                sessionId: 'acp-plan-1',
                toolCall: { toolCallId: 'tc-read', kind: 'other', title: 'mcp_dsh-manager_steward_session_list' },
                options: [{ optionId: 'allow-1', kind: 'allow_once', name: 'Allow' }],
              },
            })}\n`)
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: 911,
              method: 'session/request_permission',
              params: {
                sessionId: 'acp-plan-1',
                toolCall: { toolCallId: 'tc-write', kind: 'other', title: 'mcp_dsh-manager_steward_spawn_session' },
                options: [{ optionId: 'allow-1', kind: 'allow_once', name: 'Allow' }],
              },
            })}\n`)
          } else if (msg.id === 910) {
            outcomes.read = (msg.result as { outcome?: unknown })?.outcome
          } else if (msg.id === 911) {
            outcomes.write = (msg.result as { outcome?: unknown })?.outcome
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } })}\n`)
          }
        }
        nl = buf.indexOf('\n')
      }
    })
    clientToAgent.once('finish', () => {
      agentToClient.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })
    const fakeHandle = {
      stdin: clientToAgent,
      stdout: agentToClient,
      done,
      terminate: async () => {
        agentToClient.end()
        doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
      },
    } as unknown as SubprocessHandle
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => fakeHandle,
    } as unknown as SubprocessRuntime

    await new AgyAdapter().runTurn(fakeSubprocess, {
      prompt: 'Inspect team config in plan mode',
      cwd: '/tmp',
      model: 'default',
      externalSessionId: 'acp-plan-1',
      permissionMode: 'plan',
      permissionPolicy: 'allow',
      mcpServers: [serverCfg],
      signal: new AbortController().signal,
      onEvent: () => {},
    })
    expect(outcomes.read).toEqual({ outcome: 'selected', optionId: 'allow-1' })
    expect(outcomes.write).toEqual({ outcome: 'cancelled' })
  })

  it('probes slash commands using the caller-supplied workspace cwd for Agy, Claude Code, and Pi', async () => {
    const projectDir = '/tmp/project-with-skills'

    const agySpawnCwds: string[] = []
    const agySpawnArgvs: string[][] = []
    let agySessionNewCwd: unknown
    const agyClientToAgent = new PassThrough()
    const agyAgentToClient = new PassThrough()
    let agyDoneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const agyDone = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      agyDoneResolve = r
    })
    let agyBuf = ''
    agyClientToAgent.on('data', (chunk: Buffer) => {
      agyBuf += chunk.toString('utf8')
      let nl = agyBuf.indexOf('\n')
      while (nl !== -1) {
        const line = agyBuf.slice(0, nl).trim()
        agyBuf = agyBuf.slice(nl + 1)
        if (line !== '') {
          const msg = JSON.parse(line) as { id?: number | string; method?: string; params?: Record<string, unknown> }
          if (msg.method === 'initialize') {
            agyAgentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
          } else if (msg.method === 'session/new') {
            agySessionNewCwd = msg.params?.cwd
            agyAgentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-probe-1',
                update: {
                  sessionUpdate: 'available_commands_update',
                  availableCommands: [
                    { name: 'align', description: 'Project alignment skill' },
                  ],
                },
              },
            })}\n`)
            agyAgentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-probe-1' } })}\n`)
          } else if (msg.method === 'session/close') {
            agyAgentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          }
        }
        nl = agyBuf.indexOf('\n')
      }
    })
    agyClientToAgent.once('finish', () => {
      agyAgentToClient.end()
      agyDoneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })
    const agySubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: (opts: { cwd?: string; argv?: readonly string[] }) => {
        if (opts.cwd !== undefined) agySpawnCwds.push(opts.cwd)
        agySpawnArgvs.push([...(opts.argv ?? [])])
        return {
          stdin: agyClientToAgent,
          stdout: agyAgentToClient,
          done: agyDone,
          terminate: async () => {
            agyAgentToClient.end()
            agyDoneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const agyCmds = await new AgyAdapter().probeCommands(agySubprocess, projectDir)
    expect(agySpawnCwds).toEqual([projectDir])
    expect(agySpawnArgvs[0]).toEqual(['/usr/local/bin/agy', 'acp', '--stdio'])
    for (const argv of agySpawnArgvs) expect(argv).not.toContain('--agent')
    expect(agySessionNewCwd).toBe(projectDir)
    expect(agyCmds).toEqual([{ name: 'align', description: 'Project alignment skill', source: 'acp' }])

    const claudeSpawnCwds: string[] = []
    const claudeStdout = new PassThrough()
    const claudeStdin = new PassThrough()
    let claudeDoneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const claudeDone = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      claudeDoneResolve = r
    })
    claudeStdin.on('data', () => {
      claudeStdout.write(`${JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          response: {
            commands: [{ name: 'align', description: 'Project skill', builtin: false }],
            models: [],
          },
        },
      })}\n`)
    })
    const claudeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/claude',
      spawn: (opts: { cwd?: string }) => {
        if (opts.cwd !== undefined) claudeSpawnCwds.push(opts.cwd)
        return {
          stdin: claudeStdin,
          stdout: claudeStdout,
          done: claudeDone,
          terminate: async () => {
            claudeStdout.end()
            claudeDoneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const claudeCmds = await new ClaudeCodeAdapter().probeCommands(claudeSubprocess, projectDir)
    expect(claudeSpawnCwds).toEqual([projectDir])
    expect(claudeCmds).toEqual([{ name: 'align', description: 'Project skill', source: 'custom' }])

    const piSpawnCwds: string[] = []
    const piStdout = new PassThrough()
    let piDoneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const piDone = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      piDoneResolve = r
    })
    const piSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/pi',
      spawn: (opts: { cwd?: string }) => {
        if (opts.cwd !== undefined) piSpawnCwds.push(opts.cwd)
        queueMicrotask(() => {
          piStdout.write(`${JSON.stringify({
            type: 'response',
            command: 'get_commands',
            success: true,
            data: { commands: [{ name: 'skill:align', description: 'Pi project skill', source: 'skill' }] },
          })}\n`)
        })
        return {
          stdout: piStdout,
          done: piDone,
          terminate: async () => {
            piStdout.end()
            piDoneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const piCmds = await new PiAdapter().probeCommands(piSubprocess, projectDir)
    expect(piSpawnCwds).toEqual([projectDir])
    expect(piCmds).toEqual([{ name: 'skill:align', description: 'Pi project skill', source: 'skill' }])
  })

  it('parses Claude Code rate_limit_event into rate_limit turn events', () => {
    const state = { sawStreamDeltas: false, lastText: '' }
    const events = parseClaudeLine(JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'allowed_warning',
        rateLimitType: 'five_hour',
        utilization: 0.82,
        resetsAt: 1_800_000_000,
        unifiedWindows: {
          seven_day: { utilization: 0.45, resetsAt: 1_800_500_000 },
        },
      },
    }), state)
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('rate_limit')
    if (events[0]?.type === 'rate_limit') {
      expect(events[0].snapshot.status).toBe('ok')
      expect(events[0].snapshot.source).toBe('passive_stream')
      const buckets = events[0].snapshot.groups?.[0]?.buckets ?? []
      expect(buckets.find(b => b.id === 'claude-5h')).toMatchObject({
        remainingPercent: 18,
        usedPercent: 82,
        status: 'warning',
      })
      expect(buckets.find(b => b.id === 'claude-weekly')).toMatchObject({
        remainingPercent: 55,
        usedPercent: 45,
      })
    }
  })

  it('sanitizes CLAUDECODE* internal markers while keeping user CLAUDE_CODE_* config vars and diagnoses ENOEXEC', () => {
    const env = buildSanitizedChildEnv(
      { CODEX_HOME: '/tmp/codex-home' },
      {
        CLAUDECODE: '1',
        CLAUDECODE_SESSION: 'secret',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        CLAUDE_CODE_EXECPATH: '/usr/bin/claude',
        CLAUDE_CODE_SESSION_ID: 'sess-1',
        CLAUDE_CODE_SSE_PORT: '9999',
        CLAUDE_CODE_GIT_BASH_PATH: 'C:\\bash.exe',
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDE_CODE_TMPDIR: '/tmp/claude',
      },
    )
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.CLAUDECODE_SESSION).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.CLAUDE_CODE_EXECPATH).toBeUndefined()
    expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
    expect(env.CLAUDE_CODE_SSE_PORT).toBeUndefined()
    expect('CLAUDE_CODE_GIT_BASH_PATH' in env).toBe(false)
    expect('CLAUDE_CODE_USE_BEDROCK' in env).toBe(false)
    expect('CLAUDE_CODE_TMPDIR' in env).toBe(false)
    expect(env.CODEX_HOME).toBe('/tmp/codex-home')

    const enoexec = Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC' })
    expect(diagnoseSpawnError(enoexec, '/tmp/bad-stub').message).toContain('ENOEXEC')
  })

  it('prepares 0o600 CODEX_HOME/config.toml with bearer_token_env_var and strips user mcp_servers tables', () => {
    const sharedHome = mkdtempSync(join(tmpdir(), 'codex-shared-'))
    let taskHomePath: string | undefined
    try {
      writeFileSync(join(sharedHome, 'auth.json'), '{"token":"secret"}\n', 'utf8')
      writeFileSync(join(sharedHome, 'config.toml'), [
        'model = "gpt-5.4"',
        '',
        '[mcp_servers.user_fetch]',
        'url = "https://example.com/mcp"',
        '',
        '[mcp_servers.user_fetch.env]',
        'API_KEY = "abc"',
        '',
        '[[skills.config]]',
        'name = "plugin-skill-without-path"',
        '',
        '[features]',
        'fast_mode = true',
      ].join('\n'), { mode: 0o644 })

      const prepared = prepareCodexTaskHome(sharedHome, [{
        name: 'dsh-manager',
        url: 'http://127.0.0.1:41234/mcp',
        headers: { Authorization: 'Bearer super-secret-tok', 'X-Dsh-Session-Id': 's-1' },
      }])
      taskHomePath = prepared.codexHome

      const content = readFileSync(prepared.configPath, 'utf8')
      expect(content).toContain('model = "gpt-5.4"')
      expect(content).toContain('[features]')
      expect(content).not.toContain('user_fetch')
      expect(content).not.toContain('plugin-skill-without-path')
      expect(content).not.toContain('super-secret-tok')
      expect(content).toContain('bearer_token_env_var = "DSH_CODEX_MCP_BEARER_0"')
      expect(content).toContain('http_headers = { "X-Dsh-Session-Id" = "s-1" }')
      expect(prepared.env.DSH_CODEX_MCP_BEARER_0).toBe('super-secret-tok')
      expect(statSync(prepared.configPath).mode & 0o777).toBe(0o600)
      expect(existsSync(join(prepared.codexHome, 'auth.json'))).toBe(true)
    } finally {
      rmSync(sharedHome, { recursive: true, force: true })
      if (taskHomePath !== undefined) rmSync(taskHomePath, { recursive: true, force: true })
    }
  })

  it('drives Codex app-server bidirectional JSON-RPC with delta streaming, approvals, and token isolation', async () => {
    const sharedHome = mkdtempSync(join(tmpdir(), 'codex-rpc-shared-'))
    const spawns: Array<{ argv: readonly string[]; env?: NodeJS.ProcessEnv }> = []
    const clientRequests: Array<{ method?: string; params?: Record<string, unknown> }> = []
    const clientResponses: Array<{ id?: unknown; result?: unknown }> = []

    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/codex',
      spawn: (spec: { argv: readonly string[]; env?: NodeJS.ProcessEnv }) => {
        spawns.push({ argv: spec.argv, ...(spec.env === undefined ? {} : { env: spec.env }) })
        const clientToAgent = new PassThrough()
        const agentToClient = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((r) => {
          doneResolve = r
        })

        let turnReqId: unknown
        let buf = ''
        clientToAgent.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line !== '') {
              const msg = JSON.parse(line) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }
              if (msg.method !== undefined) {
                clientRequests.push({ method: msg.method, ...(msg.params === undefined ? {} : { params: msg.params }) })
              }
              if (msg.method === 'initialize') {
                agentToClient.write(`${JSON.stringify({ id: msg.id, result: { userAgent: 'codex-test' } })}\n`)
              } else if (msg.method === 'thread/start') {
                agentToClient.write(`${JSON.stringify({ id: msg.id, result: { thread: { id: 'thr-123' } } })}\n`)
              } else if (msg.method === 'turn/start') {
                turnReqId = msg.id
                agentToClient.write(`${JSON.stringify({ id: turnReqId, result: { turn: { id: 'turn-1' } } })}\n`)
                agentToClient.write(`${JSON.stringify({ method: 'turn/started', params: { threadId: 'thr-123', turn: { id: 'turn-1' } } })}\n`)
                agentToClient.write(`${JSON.stringify({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'r1', delta: 'thinking...' } })}\n`)
                agentToClient.write(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'm1', delta: 'Checking ' } })}\n`)
                agentToClient.write(`${JSON.stringify({
                  method: 'item/started',
                  params: { threadId: 'thr-123', turnId: 'turn-1', item: { id: 'cmd-1', type: 'commandExecution', command: 'ls -la' } },
                })}\n`)
                agentToClient.write(`${JSON.stringify({
                  id: 901,
                  method: 'item/commandExecution/requestApproval',
                  params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'cmd-1' },
                })}\n`)
              } else if (msg.id === 901) {
                clientResponses.push({ id: msg.id, result: msg.result })
                agentToClient.write(`${JSON.stringify({
                  method: 'item/completed',
                  params: { threadId: 'thr-123', turnId: 'turn-1', item: { id: 'cmd-1', type: 'commandExecution', command: 'ls -la', aggregatedOutput: 'README.md', status: 'completed', exitCode: 0 } },
                })}\n`)
                agentToClient.write(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'thr-123', turnId: 'turn-1', itemId: 'm2', delta: 'All good.' } })}\n`)
                agentToClient.write(`${JSON.stringify({
                  method: 'item/completed',
                  params: { threadId: 'thr-123', turnId: 'turn-1', item: { id: 'm2', type: 'agentMessage', text: 'All good.', phase: 'final_answer' } },
                })}\n`)
                agentToClient.write(`${JSON.stringify({
                  method: 'thread/tokenUsage/updated',
                  params: {
                    threadId: 'thr-123',
                    turnId: 'turn-1',
                    tokenUsage: {
                      modelContextWindow: 200_000,
                      last: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 50, reasoningOutputTokens: 10 },
                      total: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 50, reasoningOutputTokens: 10 },
                    },
                  },
                })}\n`)
                agentToClient.write(`${JSON.stringify({
                  method: 'turn/completed',
                  params: { threadId: 'thr-123', turn: { id: 'turn-1', status: 'completed' } },
                })}\n`)
              }
            }
            nl = buf.indexOf('\n')
          }
        })

        clientToAgent.once('finish', () => {
          agentToClient.end()
          doneResolve({ exitCode: 0, signal: null })
        })

        return {
          stdin: clientToAgent,
          stdout: agentToClient,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: 'SIGTERM' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    try {
      const adapter = new CodexAdapter([], { sharedCodexHome: sharedHome })
      const events: Array<{ type: string; delta?: string; externalSessionId?: string; callId?: string; inputTokens?: number }> = []
      const outcome = await adapter.runTurn(fakeSubprocess, {
        prompt: 'Inspect repo',
        cwd: '/tmp',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        permissionMode: 'workspace-write',
        permissionPolicy: 'allow',
        mcpServers: [{
          name: 'dsh-manager',
          url: 'http://127.0.0.1:41234/mcp',
          headers: { Authorization: 'Bearer secret-token-xyz', 'X-Dsh-Session-Id': 's-1' },
        }],
        signal: new AbortController().signal,
        onEvent: (evt) => { events.push(evt as { type: string; delta?: string; externalSessionId?: string; callId?: string; inputTokens?: number }) },
      })

      expect(spawns).toHaveLength(1)
      expect(spawns[0]!.argv).toEqual(['/usr/local/bin/codex', 'app-server', '--listen', 'stdio://'])
      expect(spawns[0]!.argv.join(' ')).not.toContain('secret-token-xyz')
      expect(spawns[0]!.env?.DSH_CODEX_MCP_BEARER_0).toBe('secret-token-xyz')
      expect(clientRequests.map(r => r.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start'])
      expect(clientResponses).toEqual([{ id: 901, result: { decision: 'accept' } }])
      expect(events.filter(e => e.type === 'thinking_delta').map(e => e.delta).join('')).toBe('thinking...')
      expect(events.filter(e => e.type === 'text_delta').map(e => e.delta).join('')).toBe('Checking All good.')
      expect(events.some(e => e.type === 'tool_start' && e.callId === 'cmd-1')).toBe(true)
      expect(events.some(e => e.type === 'tool_result' && e.callId === 'cmd-1')).toBe(true)
      expect(events.find(e => e.type === 'usage')?.inputTokens).toBe(800)
      expect(outcome).toEqual({ externalSessionId: 'thr-123', finalText: 'All good.' })
    } finally {
      rmSync(sharedHome, { recursive: true, force: true })
    }
  })

  it('enforces Codex first-turn no-progress timeout and handles thread/resume line overflow', async () => {
    const sharedHome = mkdtempSync(join(tmpdir(), 'codex-timeout-shared-'))
    const makeFakeSubprocess = (mode: 'stall' | 'overflow') => {
      let attempt = 0
      return {
        resolveExecutable: async () => '/usr/local/bin/codex',
        spawn: () => {
          attempt += 1
          const clientToAgent = new PassThrough()
          const agentToClient = new PassThrough()
          let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
          const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((r) => {
            doneResolve = r
          })
          let buf = ''
          clientToAgent.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8')
            let nl = buf.indexOf('\n')
            while (nl !== -1) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              if (line !== '') {
                const msg = JSON.parse(line) as { id?: number; method?: string }
                if (msg.method === 'initialize') {
                  agentToClient.write(`${JSON.stringify({ id: msg.id, result: {} })}\n`)
                } else if (msg.method === 'thread/resume') {
                  if (mode === 'overflow') {
                    // Exceeds maxLineBytes configured for test.
                    agentToClient.write(`${JSON.stringify({ id: msg.id, result: { thread: { id: 'old', turns: 'x'.repeat(2048) } } })}\n`)
                  }
                } else if (msg.method === 'thread/start') {
                  agentToClient.write(`${JSON.stringify({ id: msg.id, result: { thread: { id: `fresh-${attempt}` } } })}\n`)
                } else if (msg.method === 'turn/start') {
                  agentToClient.write(`${JSON.stringify({ id: msg.id, result: { turn: { id: 't-1' } } })}\n`)
                  if (mode === 'stall') {
                    // userMessage echo + retrying error must NOT clear first-turn no-progress timeout.
                    agentToClient.write(`${JSON.stringify({ method: 'turn/started', params: { threadId: `fresh-${attempt}`, turn: { id: 't-1' } } })}\n`)
                    agentToClient.write(`${JSON.stringify({ method: 'item/started', params: { threadId: `fresh-${attempt}`, turnId: 't-1', item: { id: 'u1', type: 'userMessage' } } })}\n`)
                    agentToClient.write(`${JSON.stringify({ method: 'error', params: { threadId: `fresh-${attempt}`, turnId: 't-1', willRetry: true, error: { message: 'reconnecting...' } } })}\n`)
                  } else {
                    agentToClient.write(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: `fresh-${attempt}`, turnId: 't-1', itemId: 'm1', delta: 'Recovered' } })}\n`)
                    agentToClient.write(`${JSON.stringify({ method: 'turn/completed', params: { threadId: `fresh-${attempt}`, turn: { id: 't-1', status: 'completed' } } })}\n`)
                  }
                }
              }
              nl = buf.indexOf('\n')
            }
          })
          clientToAgent.once('finish', () => {
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: null })
          })
          return {
            stdin: clientToAgent,
            stdout: agentToClient,
            done,
            collected: { stderr: { readFrom: () => ({ text: '' }) } },
            terminate: () => {
              agentToClient.end()
              doneResolve({ exitCode: 0, signal: 'SIGTERM' })
            },
          } as unknown as SubprocessHandle
        },
      } as unknown as SubprocessRuntime
    }

    try {
      const stalledAdapter = new CodexAdapter([], {
        sharedCodexHome: sharedHome,
        firstTurnNoProgressTimeoutMs: 60,
        semanticInactivityTimeoutMs: 5_000,
        gracefulShutdownTimeoutMs: 100,
      })
      await expect(stalledAdapter.runTurn(makeFakeSubprocess('stall'), {
        prompt: 'Hi',
        cwd: '/tmp',
        permissionPolicy: 'allow',
        signal: new AbortController().signal,
        onEvent: () => {},
      })).rejects.toThrow(/no progress timeout/i)

      const strictOverflowAdapter = new CodexAdapter([], {
        sharedCodexHome: sharedHome,
        maxLineBytes: 512,
        fallbackOnResumeError: false,
        gracefulShutdownTimeoutMs: 100,
      })
      await expect(strictOverflowAdapter.runTurn(makeFakeSubprocess('overflow'), {
        prompt: 'Hi',
        cwd: '/tmp',
        externalSessionId: 'oversized-thread',
        permissionPolicy: 'allow',
        signal: new AbortController().signal,
        onEvent: () => {},
      })).rejects.toBeInstanceOf(ResumeRejectedError)

      const fallbackOverflowAdapter = new CodexAdapter([], {
        sharedCodexHome: sharedHome,
        maxLineBytes: 512,
        fallbackOnResumeError: true,
        gracefulShutdownTimeoutMs: 100,
      })
      const recovered = await fallbackOverflowAdapter.runTurn(makeFakeSubprocess('overflow'), {
        prompt: 'Continue',
        cwd: '/tmp',
        externalSessionId: 'oversized-thread',
        permissionPolicy: 'allow',
        signal: new AbortController().signal,
        onEvent: () => {},
      })
      expect(recovered.externalSessionId).toBe('fresh-2')
      expect(recovered.finalText).toBe('Recovered')
    } finally {
      rmSync(sharedHome, { recursive: true, force: true })
    }
  })

  it('hardens Claude Code: bidirectional control_request, prompt_too_long/refusal, resume usage baseline, and error linger termination', async () => {
    const replyJson = buildClaudeControlResponse({
      type: 'control_request',
      request_id: 'req-1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls', run_in_background: true } },
    }, 'allow')
    expect(replyJson).toBeDefined()
    const reply = JSON.parse(replyJson!) as { response: { response: { behavior: string; updatedInput: Record<string, unknown> } } }
    expect(reply.response.response.behavior).toBe('allow')
    expect(reply.response.response.updatedInput.run_in_background).toBe(false)

    expect(() => checkClaudeRootSudoPreflight('bypassPermissions', {}, () => 0)).toThrow(/root\/sudo/i)
    expect(() => checkClaudeRootSudoPreflight('bypassPermissions', { IS_SANDBOX: '1' }, () => 0)).not.toThrow()

    const overflowState: ClaudeParseState = { sawStreamDeltas: false, lastText: '' }
    parseClaudeLine(JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Let me check...' }, { type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
    }), overflowState)
    expect(deliverableText(overflowState)).toBe('')
    parseClaudeLine(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'prompt_too_long',
      result: 'Prompt is too long',
    }), overflowState)
    expect(overflowState.resumeRejected).toBe(true)
    expect(overflowState.errorText).toContain('prompt_too_long')

    const refusalState: ClaudeParseState = { sawStreamDeltas: false, lastText: '' }
    parseClaudeLine(JSON.stringify({ type: 'system', subtype: 'model_refusal_no_fallback' }), refusalState)
    parseClaudeLine(JSON.stringify({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      stop_reason: 'refusal',
      result: 'Cannot help with that',
    }), refusalState)
    expect(refusalState.resumeRejected).toBe(true)
    expect(refusalState.errorText).toContain('stop_reason=refusal')

    const resumeNoBaseline: ClaudeParseState = { sawStreamDeltas: false, lastText: '', isResume: true }
    expect(parseClaudeLine(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'ok',
      modelUsage: { 'claude-sonnet': { inputTokens: 99_000, outputTokens: 5_000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    }), resumeNoBaseline)).toEqual([])

    const resumeWithBaseline: ClaudeParseState = {
      sawStreamDeltas: false,
      lastText: '',
      isResume: true,
      usageBaseline: { 'claude-sonnet': { inputTokens: 90_000, outputTokens: 4_000, cacheReadTokens: 0, cacheWriteTokens: 0 } },
    }
    expect(parseClaudeLine(JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'ok',
      modelUsage: { 'claude-sonnet': { inputTokens: 91_200, outputTokens: 4_150, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    }), resumeWithBaseline)).toEqual([{
      type: 'usage',
      inputTokens: 1_200,
      outputTokens: 150,
      isTurnTotal: true,
    }])

    let terminatedByLinger = false
    const wroteFrames: string[] = []
    const claudeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/claude',
      spawn: () => {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((r) => {
          doneResolve = r
        })
        let buf = ''
        stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line !== '') {
              wroteFrames.push(line)
              const parsed = JSON.parse(line) as { type?: string }
              if (parsed.type === 'user') {
                stdout.write(`${JSON.stringify({
                  type: 'control_request',
                  request_id: 'ctrl-1',
                  request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo 1', run_in_background: true } },
                })}\n`)
              } else if (parsed.type === 'control_response') {
                stdout.write(`${JSON.stringify({
                  type: 'result',
                  subtype: 'error_during_execution',
                  is_error: true,
                  stop_reason: 'refusal',
                  result: 'refused',
                })}\n`)
                // Deliberately do NOT end stdout or exit to exercise errorResultGraceMs termination!
              }
            }
            nl = buf.indexOf('\n')
          }
        })
        return {
          stdin,
          stdout,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            terminatedByLinger = true
            stdout.end()
            doneResolve({ exitCode: null, signal: 'SIGTERM' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const claude = new ClaudeCodeAdapter([], { errorResultGraceMs: 40 })
    await expect(claude.runTurn(claudeSubprocess, {
      prompt: 'Run tool',
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
    })).rejects.toBeInstanceOf(ResumeRejectedError)
    expect(terminatedByLinger).toBe(true)
    expect(wroteFrames.some(f => f.includes('"control_response"') && f.includes('"run_in_background":false'))).toBe(true)
  })

  it('hardens Pi: retry recovery clears errorText, strips control/tool markup, locks --session, and answers extension_ui_request', async () => {
    expect(stripPiToolCallMarkup('Hi <|tool_call|>call:bash{cmd:<|"|>ls<|"|>}<tool_call|> world!')).toBe('Hi  world!')

    const piState: PiParseState = { sawStreamDeltas: false, lastText: '' }
    const streamedChunks: string[] = []
    for (const delta of ['Hello ', 'ca', 'll:read{path:<|"|>a.ts<|"|>}<tool_call|>', ' <|end|>done']) {
      for (const evt of parsePiLine(JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta },
      }), piState)) {
        if (evt.type === 'text_delta') streamedChunks.push(evt.delta)
      }
    }
    for (const evt of parsePiLine(JSON.stringify({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Hello done' }], stopReason: 'error', errorMessage: '429 transient' },
    }), piState)) {
      if (evt.type === 'text_delta') streamedChunks.push(evt.delta)
    }
    expect(streamedChunks.join('')).toBe('Hello  done')
    expect(piState.errorText).toBe('429 transient')

    parsePiLine(JSON.stringify({ type: 'auto_retry_start' }), piState)
    expect(piState.errorText).toBeUndefined()
    expect(piState.lastText).toBe('')
    parsePiLine(JSON.stringify({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Recovered answer' }], stopReason: 'stop' },
    }), piState)
    parsePiLine(JSON.stringify({ type: 'auto_retry_end', success: true }), piState)
    parsePiLine(JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop' }] }), piState)
    expect(piState.errorText).toBeUndefined()
    expect(piState.lastText).toBe('Recovered answer')
    expect(piState.sawAgentEnd).toBe(true)

    const sessionDir = mkdtempSync(join(tmpdir(), 'pi-lock-test-'))
    const sessionFile = join(sessionDir, 'sess.jsonl')
    try {
      const release = acquirePiSessionLock(sessionFile)
      expect(() => acquirePiSessionLock(sessionFile)).toThrow(/locked/i)
      release()
      const release2 = acquirePiSessionLock(sessionFile)
      release2()
    } finally {
      rmSync(sessionDir, { recursive: true, force: true })
    }

    expect(JSON.parse(buildPiExtensionDialogResponse({
      type: 'extension_ui_request',
      id: 'ui-1',
      method: 'confirm',
    })!)).toEqual({ type: 'extension_ui_response', id: 'ui-1', cancelled: true })

    const rpcWrites: string[] = []
    const piSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/pi',
      spawn: () => {
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((r) => {
          doneResolve = r
        })
        let buf = ''
        stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (line !== '') {
              rpcWrites.push(line)
              const msg = JSON.parse(line) as { type?: string }
              if (msg.type === 'prompt') {
                stdout.write(`${JSON.stringify({ type: 'extension_ui_request', id: 'dlg-1', method: 'select' })}\n`)
              } else if (msg.type === 'extension_ui_response') {
                stdout.write(`${JSON.stringify({
                  type: 'message_update',
                  assistantMessageEvent: { type: 'text_delta', delta: 'Image ok' },
                })}\n`)
                stdout.write(`${JSON.stringify({
                  type: 'agent_end',
                  messages: [{ role: 'assistant', stopReason: 'stop' }],
                })}\n`)
                stdout.end()
                doneResolve({ exitCode: 0, signal: null })
              }
            }
            nl = buf.indexOf('\n')
          }
        })
        return {
          stdin,
          stdout,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            stdout.end()
            doneResolve({ exitCode: 0, signal: 'SIGTERM' })
          },
        } as unknown as SubprocessHandle
      },
    } as unknown as SubprocessRuntime

    const pi = new PiAdapter()
    const piOut = await pi.runTurn(piSubprocess, {
      prompt: 'See image',
      images: [{ mediaType: 'image/png', base64: 'AQID' }],
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
    })
    expect(piOut.finalText).toBe('Image ok')
    expect(rpcWrites.some(w => w.includes('"extension_ui_response"') && w.includes('"cancelled":true'))).toBe(true)
  })

  it('keeps Pi RPC stdin open across agent_end(willRetry=true) until final agent_end', () => {
    const state: PiParseState = { sawStreamDeltas: false, lastText: '' }
    const retryEvents = [
      ...parsePiLine(JSON.stringify({
        type: 'turn_end',
        message: { role: 'assistant', stopReason: 'error', errorMessage: 'Connection error.' },
      }), state),
      ...parsePiLine(JSON.stringify({
        type: 'agent_end',
        messages: [{ role: 'assistant', stopReason: 'error', errorMessage: 'Connection error.' }],
        willRetry: true,
      }), state),
    ]
    expect(retryEvents).toEqual([])
    expect(state.sawAgentEnd).toBeUndefined()
    expect(state.errorText).toBe('Connection error.')

    parsePiLine(JSON.stringify({ type: 'auto_retry_start', attempt: 1, errorMessage: 'Connection error.' }), state)
    expect(state.errorText).toBeUndefined()
    const recoveredEvents = [
      ...parsePiLine(JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'Recovered after willRetry' },
      }), state),
      ...parsePiLine(JSON.stringify({
        type: 'agent_end',
        messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Recovered after willRetry' }] }],
      }), state),
    ]
    expect(recoveredEvents).toEqual([{ type: 'text_delta', delta: 'Recovered after willRetry' }])
    expect(state.sawAgentEnd).toBe(true)
    expect(state.errorText).toBeUndefined()
  })
})

describe('environment sanitizing and Cursor adapter', () => {
    it('strips internal CLAUDECODE* nesting markers while preserving user CLAUDE_CODE_* config and enriches GUI PATH with ~/.cursor/bin', async () => {
      expect(isInternalClaudeCodeEnvKey('CLAUDECODE')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('claudecode')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('CLAUDECODE_CUSTOM_FLAG')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_ENTRYPOINT')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_EXECPATH')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_SESSION_ID')).toBe(true)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_SSE_PORT')).toBe(true)

      expect(isInternalClaudeCodeEnvKey('CLAUDECODEX')).toBe(false)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_GIT_BASH_PATH')).toBe(false)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_USE_BEDROCK')).toBe(false)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_TMPDIR')).toBe(false)
      expect(isInternalClaudeCodeEnvKey('CLAUDE_CODE_MAX_OUTPUT_TOKENS')).toBe(false)

      const sampleEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        CLAUDECODE: '1',
        CLAUDECODE_SUBAGENT: 'yes',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        CLAUDE_CODE_EXECPATH: '/usr/local/bin/claude',
        CLAUDE_CODE_SESSION_ID: 'sess-123',
        CLAUDE_CODE_SSE_PORT: '9999',
        CLAUDECODEX: 'keep',
        CLAUDE_CODE_USE_BEDROCK: '1',
        CLAUDE_CODE_TMPDIR: '/tmp/claude-user',
      }
      const sanitized = sanitizeExternalCliEnv(sampleEnv, undefined, { home: '/Users/tester', platform: 'darwin' })
      expect(sanitized.CLAUDECODE).toBeUndefined()
      expect(sanitized.CLAUDECODE_SUBAGENT).toBeUndefined()
      expect(sanitized.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
      expect(sanitized.CLAUDE_CODE_EXECPATH).toBeUndefined()
      expect(sanitized.CLAUDE_CODE_SESSION_ID).toBeUndefined()
      expect(sanitized.CLAUDE_CODE_SSE_PORT).toBeUndefined()
      expect(sanitized.CLAUDECODEX).toBe('keep')
      expect(sanitized.CLAUDE_CODE_USE_BEDROCK).toBe('1')
      expect(sanitized.CLAUDE_CODE_TMPDIR).toBe('/tmp/claude-user')
      expect(sanitized.PATH?.startsWith('/usr/bin:/bin')).toBe(true)
      expect(sanitized.PATH).toContain('/Users/tester/.cursor/bin')
      expect(sanitized.PATH).toContain('/Users/tester/.local/bin')

      const overlay = buildExternalSubprocessEnv({ CUSTOM_KEY: 'v1' }, sampleEnv, { home: '/Users/tester', platform: 'darwin' })
      expect('CLAUDECODE' in overlay && overlay.CLAUDECODE === undefined).toBe(true)
      expect('CLAUDECODE_SUBAGENT' in overlay && overlay.CLAUDECODE_SUBAGENT === undefined).toBe(true)
      expect(overlay.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
      expect(overlay.CLAUDE_CODE_EXECPATH).toBeUndefined()
      expect(overlay.CLAUDE_CODE_SESSION_ID).toBeUndefined()
      expect(overlay.CLAUDE_CODE_SSE_PORT).toBeUndefined()
      expect(overlay.CUSTOM_KEY).toBe('v1')
      expect(overlay.PATH).toContain('/Users/tester/.cursor/bin')

      const guiPath = buildGuiFallbackPath('/usr/bin', { home: '/Users/tester', platform: 'darwin', env: {} })
      expect(guiPath.split(':').slice(0, 3)).toEqual([
        '/usr/bin',
        '/Users/tester/.local/bin',
        '/Users/tester/.cursor/bin',
      ])

      // resolveAgentExecutable falls back via GUI PATH when primary lookup misses
      const seenLookups: Array<{ cmd: string; pathEnv?: string | undefined }> = []
      const fakeSubprocess = {
        resolveExecutable: async (cmd: string, env?: Readonly<Record<string, string>>) => {
          seenLookups.push({ cmd, pathEnv: env?.PATH })
          if (env?.PATH?.includes('.cursor/bin')) {
            return '/Users/tester/.cursor/bin/agent'
          }
          throw new Error('not found')
        },
      } as unknown as SubprocessRuntime
      const prevPath = process.env.PATH
      process.env.PATH = '/usr/bin:/bin'
      try {
        const resolved = await resolveAgentExecutable(fakeSubprocess, 'agent')
        expect(resolved).toBe('/Users/tester/.cursor/bin/agent')
        expect(seenLookups.length).toBeGreaterThanOrEqual(2)
      } finally {
        if (prevPath === undefined) delete process.env.PATH
        else process.env.PATH = prevPath
      }
    })

    it('supports CursorAdapter probe (agent/cursor-agent fallback, status, --list-models, parameterized ACP models), permissions, MCP, and session/load', async () => {
      expect(parseCursorAuthStatus('\u001b[32m✓\u001b[39m Logged in as private@example.com\n', 0)).toEqual({
        authenticated: true,
        method: 'cursor_login',
        summary: 'Logged in',
      })
      expect(parseCursorAuthStatus("Not logged in. Run 'agent login' first.\n", 1)).toEqual({
        authenticated: false,
        method: 'cursor_login',
        summary: 'Not logged in',
      })

      expect(parseCursorModelId('claude-opus-5-5[context=300k,effort=medium,fast=false]')).toEqual({
        rawId: 'claude-opus-5-5[context=300k,effort=medium,fast=false]',
        baseId: 'claude-opus-5-5',
        params: { context: '300k', effort: 'medium', fast: 'false' },
        effort: 'medium',
        contextWindow: 300_000,
        fast: false,
      })
      expect(parseCursorModelId('gemini-4-neon[context=300k,reasoning_effort=high]')).toMatchObject({
        baseId: 'gemini-4-neon',
        effort: 'high',
        contextWindow: 300_000,
      })

      expect(parseCursorListModelsOutput(
        'Available models\n\nauto - Auto (current, default)\ngpt-5.3-codex-high - Codex 5.3 High\ngrok-4.7-low - Grok 4.7 Low Fast\u200b\u200b\n',
      )).toEqual([
        { id: 'default', name: 'Auto (Cursor default)' },
        { id: 'gpt-5.3-codex-high', name: 'Codex 5.3 High' },
        { id: 'grok-4.7-low', name: 'Grok 4.7 Low Fast' },
      ])

      const advertisedSet = new Set([
        'default[]',
        'claude-opus-5-5[context=300k,effort=medium,fast=false]',
        'gpt-5.3-codex[reasoning=medium,fast=false]',
        'gemini-4-hydrogen[context=300k,reasoning_effort=high]',
      ])
      expect(resolveCursorModelAndEffort('default', undefined, advertisedSet)).toEqual({ targetModelId: 'default[]' })
      expect(resolveCursorModelAndEffort('claude-opus-5-5', 'medium', advertisedSet)).toEqual({
        targetModelId: 'claude-opus-5-5[context=300k,effort=medium,fast=false]',
      })
      expect(resolveCursorModelAndEffort('gpt-5.3-codex-medium', undefined, advertisedSet)).toEqual({
        targetModelId: 'gpt-5.3-codex[reasoning=medium,fast=false]',
      })
      expect(resolveCursorModelAndEffort('nonexistent-model', undefined, advertisedSet)).toEqual({
        unknownModel: 'nonexistent-model',
      })

      // Unavailable when neither `agent` nor `cursor-agent` exists
      const missingSubprocess = {
        resolveExecutable: async (cmd: string) => {
          throw new Error(`ENOENT: ${cmd} not found`)
        },
        spawn: () => {
          throw new Error('should not spawn')
        },
      } as unknown as SubprocessRuntime
      const cursorMissing = await new CursorAdapter().probe(missingSubprocess)
      expect(cursorMissing.available).toBe(false)
      expect(cursorMissing.command).toBe('agent')
      expect(cursorMissing.permissionModes.map(m => m.id)).toEqual(['agent', 'plan', 'ask'])

      // Falls back to `cursor-agent`, probes version + status + --list-models + ACP catalog, and runs turns
      const seenConfigSets: Array<{ configId: string; value: string }> = []
      const seenModes: string[] = []
      const seenMcpServers: unknown[] = []
      const planOutcomes: Record<string, unknown> = {}
      const agentOutcomes: Record<string, unknown> = {}
      const serverCfg = {
        name: 'dsh-manager',
        url: 'http://127.0.0.1:41234/mcp',
        headers: { Authorization: 'Bearer tok-cursor' },
        tools: [],
      } as const

      const fakeSubprocess = {
        resolveExecutable: async (cmd: string) => {
          if (cmd === 'cursor-agent') return '/Users/test/.local/bin/cursor-agent'
          throw new Error('ENOENT: agent not found')
        },
        spawn: (opts: { argv: readonly string[]; cwd?: string }) => {
          const args = opts.argv.slice(1)
          const clientToAgent = new PassThrough()
          const agentToClient = new PassThrough()
          let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
          const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
            doneResolve = r
          })

          if (args[0] === '--version') {
            queueMicrotask(() => {
              agentToClient.end('2026.11.22-e9042b2\n')
              doneResolve({ exitCode: 0, signal: null, stdout: '2026.11.22-e9042b2\n', stderr: '' })
            })
            return {
              stdin: clientToAgent,
              stdout: agentToClient,
              done,
              collected: { stdout: { readFrom: () => ({ text: '2026.11.22-e9042b2\n' }) }, stderr: { readFrom: () => ({ text: '' }) } },
              terminate: async () => {},
            } as unknown as SubprocessHandle
          }

          if (args[0] === 'status') {
            const text = '✓ Logged in as hidden@example.com\n'
            queueMicrotask(() => {
              agentToClient.end(text)
              doneResolve({ exitCode: 0, signal: null, stdout: text, stderr: '' })
            })
            return {
              stdin: clientToAgent,
              stdout: agentToClient,
              done,
              collected: { stdout: { readFrom: () => ({ text }) }, stderr: { readFrom: () => ({ text: '' }) } },
              terminate: async () => {},
            } as unknown as SubprocessHandle
          }

          if (args[0] === '--list-models') {
            const text = 'Available models\n\nauto - Auto (current, default)\nclaude-opus-5-5 - Claude Opus 5.5\n'
            queueMicrotask(() => {
              agentToClient.end(text)
              doneResolve({ exitCode: 0, signal: null, stdout: text, stderr: '' })
            })
            return {
              stdin: clientToAgent,
              stdout: agentToClient,
              done,
              collected: { stdout: { readFrom: () => ({ text }) }, stderr: { readFrom: () => ({ text: '' }) } },
              terminate: async () => {},
            } as unknown as SubprocessHandle
          }

          // ACP stdio mode (`cursor-agent acp`)
          let buf = ''
          let currentMode = 'agent'
          let promptReqId: number | string | undefined
          clientToAgent.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8')
            let nl = buf.indexOf('\n')
            while (nl !== -1) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              if (line !== '') {
                const msg = JSON.parse(line) as { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }
                if (msg.method === 'initialize') {
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                      protocolVersion: 1,
                      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, promptCapabilities: { image: true } },
                    },
                  })}\n`)
                } else if (msg.method === 'session/new') {
                  seenMcpServers.push(msg.params?.mcpServers)
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    id: msg.id,
                    result: {
                      sessionId: 'cursor-sess-1',
                      modes: {
                        currentModeId: 'agent',
                        availableModes: [
                          { id: 'agent', name: 'Agent' },
                          { id: 'plan', name: 'Plan' },
                          { id: 'ask', name: 'Ask' },
                        ],
                      },
                      models: {
                        currentModelId: 'default[]',
                        availableModels: [
                          { modelId: 'default[]', name: 'Auto' },
                          { modelId: 'claude-opus-5-5[context=300k,effort=medium,fast=false]', name: 'claude-opus-5-5' },
                        ],
                      },
                      configOptions: [
                        {
                          id: 'model',
                          name: 'Model',
                          category: 'model',
                          type: 'select',
                          currentValue: 'default[]',
                          options: [
                            { value: 'default[]', name: 'Auto' },
                            { value: 'claude-opus-5-5[context=300k,effort=medium,fast=false]', name: 'claude-opus-5-5' },
                          ],
                        },
                      ],
                    },
                  })}\n`)
                  setTimeout(() => {
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      method: 'session/update',
                      params: {
                        sessionId: 'cursor-sess-1',
                        update: {
                          sessionUpdate: 'available_commands_update',
                          availableCommands: [{ name: 'align', description: 'Align design' }],
                        },
                      },
                    })}\n`)
                  }, 15)
                } else if (msg.method === 'session/load') {
                  const sid = msg.params?.sessionId
                  if (sid === 'cursor-dead') {
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: msg.id,
                      error: { code: -32602, message: 'Invalid params', data: { message: 'Session "cursor-dead" not found' } },
                    })}\n`)
                  } else {
                    seenMcpServers.push(msg.params?.mcpServers)
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: msg.id,
                      result: {
                        models: {
                          currentModelId: 'default[]',
                          availableModels: [
                            { modelId: 'default[]', name: 'Auto' },
                            { modelId: 'claude-opus-5-5[context=300k,effort=medium,fast=false]', name: 'claude-opus-5-5' },
                          ],
                        },
                      },
                    })}\n`)
                  }
                } else if (msg.method === 'session/set_mode') {
                  currentMode = String(msg.params?.modeId ?? 'agent')
                  seenModes.push(currentMode)
                  agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
                } else if (msg.method === 'session/set_config_option') {
                  const cfgId = String(msg.params?.configId ?? '')
                  const val = String(msg.params?.value ?? '')
                  seenConfigSets.push({ configId: cfgId, value: val })
                  if (cfgId !== 'model') {
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: msg.id,
                      error: { code: -32602, message: 'Invalid params', data: { message: `Unknown config option: ${cfgId}` } },
                    })}\n`)
                  } else {
                    agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
                  }
                } else if (msg.method === 'session/prompt') {
                  promptReqId = msg.id
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'cursor-sess-1',
                      update: { sessionUpdate: 'session_info_update', title: 'Cursor Test' },
                    },
                  })}\n`)
                  if (currentMode === 'plan') {
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: 951,
                      method: 'session/request_permission',
                      params: {
                        sessionId: 'cursor-sess-1',
                        toolCall: {
                          toolCallId: 'c-read',
                          kind: 'other',
                          title: 'dsh-manager-steward_main_status: steward_main_status',
                        },
                        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }],
                      },
                    })}\n`)
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: 952,
                      method: 'session/request_permission',
                      params: {
                        sessionId: 'cursor-sess-1',
                        toolCall: {
                          toolCallId: 'c-exec',
                          kind: 'execute',
                          title: 'Run shell command',
                        },
                        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }],
                      },
                    })}\n`)
                  } else {
                    agentToClient.write(`${JSON.stringify({
                      jsonrpc: '2.0',
                      id: 953,
                      method: 'session/request_permission',
                      params: {
                        sessionId: 'cursor-sess-1',
                        toolCall: { toolCallId: 'c-edit', kind: 'edit', title: 'Edit file' },
                        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }],
                      },
                    })}\n`)
                  }
                } else if (msg.id === 951) {
                  planOutcomes.readMcp = (msg.result as { outcome?: unknown })?.outcome
                } else if (msg.id === 952) {
                  planOutcomes.execute = (msg.result as { outcome?: unknown })?.outcome
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'cursor-sess-1',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Plan check done.' } },
                    },
                  })}\n`)
                  agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } })}\n`)
                } else if (msg.id === 953) {
                  agentOutcomes.edit = (msg.result as { outcome?: unknown })?.outcome
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'cursor-sess-1',
                      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Agent edit done.' } },
                    },
                  })}\n`)
                  agentToClient.write(`${JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'session/update',
                    params: {
                      sessionId: 'cursor-sess-1',
                      update: { sessionUpdate: 'session_info_update', title: 'Renamed after text' },
                    },
                  })}\n`)
                  agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: promptReqId, result: { stopReason: 'end_turn' } })}\n`)
                } else if (msg.method === 'session/close') {
                  agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
                }
              }
              nl = buf.indexOf('\n')
            }
          })
          clientToAgent.once('finish', () => {
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          })
          return {
            stdin: clientToAgent,
            stdout: agentToClient,
            done,
            collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
            terminate: async () => {
              agentToClient.end()
              doneResolve({ exitCode: 0, signal: 'SIGTERM', stdout: '', stderr: '' })
            },
          } as unknown as SubprocessHandle
        },
      } as unknown as SubprocessRuntime

      const cursor = new CursorAdapter()
      const probed = await cursor.probe(fakeSubprocess)
      expect(probed.available).toBe(true)
      expect(probed.executablePath).toBe('/Users/test/.local/bin/cursor-agent')
      expect(probed.version).toBe('2026.11.22-e9042b2')
      expect(probed.authStatus).toEqual({ authenticated: true, method: 'cursor_login', summary: 'Logged in' })
      expect(probed.models).toEqual([
        { id: 'default', name: 'Auto (Cursor default)' },
        { id: 'claude-opus-5-5[context=300k,effort=medium,fast=false]', name: 'claude-opus-5-5 (medium · 300k)' },
      ])
      expect(probed.modelContextWindows).toEqual({
        'claude-opus-5-5[context=300k,effort=medium,fast=false]': 300_000,
      })
      expect(probed.commands).toEqual([{ name: 'align', description: 'Align design', source: 'acp' }])

      // Turn 1: plan mode + MCP bridge + parameterized model + effort (no thought_level RPC!)
      const planOutcome = await cursor.runTurn(fakeSubprocess, {
        prompt: 'Check board in plan mode',
        cwd: '/tmp',
        model: 'claude-opus-5-5',
        reasoningEffort: 'medium',
        permissionMode: 'plan',
        permissionPolicy: 'allow',
        mcpServers: [serverCfg],
        signal: new AbortController().signal,
        onEvent: () => {},
      })
      expect(planOutcome.externalSessionId).toBe('cursor-sess-1')
      expect(planOutcome.finalText).toBe('Plan check done.')
      expect(planOutcomes.readMcp).toEqual({ outcome: 'selected', optionId: 'allow-once' })
      expect(planOutcomes.execute).toEqual({ outcome: 'cancelled' })
      expect(seenModes).toContain('plan')
      expect(seenConfigSets).toEqual([
        { configId: 'model', value: 'claude-opus-5-5[context=300k,effort=medium,fast=false]' },
      ])
      expect(seenMcpServers[1]).toEqual([{
        type: 'http',
        name: 'dsh-manager',
        url: 'http://127.0.0.1:41234/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer tok-cursor' }],
      }])

      // Turn 2: session/load resume in agent mode; session_info_update after text does NOT wipe finalText
      const agentOutcome = await cursor.runTurn(fakeSubprocess, {
        prompt: 'Resume in agent mode',
        cwd: '/tmp',
        model: 'default',
        externalSessionId: 'cursor-sess-1',
        permissionMode: 'agent',
        permissionPolicy: 'allow',
        mcpServers: [serverCfg],
        signal: new AbortController().signal,
        onEvent: () => {},
      })
      expect(agentOutcome.finalText).toBe('Agent edit done.')
      expect(agentOutcomes.edit).toEqual({ outcome: 'selected', optionId: 'allow-once' })
      expect(seenMcpServers[2]).toEqual(seenMcpServers[1])

      // Turn 3: dead session/load triggers ExternalResumeRejectedError
      await expect(cursor.runTurn(fakeSubprocess, {
        prompt: 'Dead session',
        cwd: '/tmp',
        model: 'default',
        externalSessionId: 'cursor-dead',
        permissionMode: 'agent',
        permissionPolicy: 'allow',
        signal: new AbortController().signal,
        onEvent: () => {},
      })).rejects.toBeInstanceOf(ExternalResumeRejectedError)

      await cursor.dispose()
    })
})

describe('external agent narration boundaries and probe errors', () => {
  async function runAgyNarrationTurn(updates: readonly Record<string, unknown>[]): Promise<{ finalText: string }> {
    const clientToAgent = new PassThrough()
    const agentToClient = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
      doneResolve = r
    })
    let buf = ''
    clientToAgent.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line !== '') {
          const msg = JSON.parse(line) as { id?: number | string; method?: string }
          if (msg.method === 'initialize') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`)
          } else if (msg.method === 'session/new') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-boundary-1' } })}\n`)
          } else if (msg.method === 'session/set_mode') {
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
          } else if (msg.method === 'session/prompt') {
            for (const update of updates) {
              agentToClient.write(`${JSON.stringify({
                jsonrpc: '2.0',
                method: 'session/update',
                params: { sessionId: 'acp-boundary-1', update },
              })}\n`)
            }
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
          }
        }
        nl = buf.indexOf('\n')
      }
    })
    clientToAgent.once('finish', () => {
      agentToClient.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })
    const fakeHandle = {
      stdin: clientToAgent,
      stdout: agentToClient,
      done,
      terminate: async () => {
        agentToClient.end()
        doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
      },
    } as unknown as SubprocessHandle
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => fakeHandle,
    } as unknown as SubprocessRuntime
    return new AgyAdapter().runTurn(fakeSubprocess, {
      prompt: 'Inspect the repository',
      cwd: '/tmp',
      model: 'default',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
    })
  }

  it('returns only the ACP narration that follows the last tool boundary', async () => {
    const outcome = await runAgyNarrationTurn([
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me inspect the files first.' } },
      { sessionUpdate: 'tool_call', toolCallId: 'tc-boundary-1', title: 'Read', kind: 'read' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'tc-boundary-1', status: 'completed', content: [] },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The final answer.' } },
    ])
    expect(outcome.finalText).toBe('The final answer.')
  })

  it('returns empty ACP finalText when the turn ends after a tool boundary', async () => {
    const outcome = await runAgyNarrationTurn([
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me inspect the files first.' } },
      { sessionUpdate: 'tool_call', toolCallId: 'tc-boundary-2', title: 'Read', kind: 'read' },
      { sessionUpdate: 'tool_call_update', toolCallId: 'tc-boundary-2', status: 'completed', content: [] },
    ])
    expect(outcome.finalText).toBe('')
  })

  it('separates claude pre-tool narration from the deliverable answer', () => {
    const state: ClaudeParseState = { sawStreamDeltas: false, lastText: '' }
    expect(parseClaudeLine(JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Let me inspect the files first.' },
          { type: 'tool_use', id: 'tc-1', name: 'Read', input: { file_path: 'a.ts' } },
        ],
      },
    }), state)).toEqual([
      { type: 'text', text: 'Let me inspect the files first.' },
      { type: 'tool_start', callId: 'tc-1', name: 'Read', arguments: '{"file_path":"a.ts"}' },
    ])
    expect(deliverableText(state)).toBe('')
    parseClaudeLine(JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'The final answer.' }] },
    }), state)
    expect(deliverableText(state)).toBe('The final answer.')
  })

  function claudeProbeRuntime(writeCatalog: (stdout: PassThrough) => void, failRead: boolean): SubprocessRuntime {
    const runtime = {
      resolveExecutable: async () => '/usr/local/bin/claude',
      spawn: (opts: { argv?: readonly string[] }) => {
        const argv = opts.argv ?? []
        if (argv[1] === '--version') {
          return {
            stdin: undefined,
            stdout: new PassThrough(),
            done: Promise.resolve({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
            collected: { stdout: { readFrom: () => ({ text: '2.0.0 (Claude Code)' }) }, stderr: { readFrom: () => ({ text: '' }) } },
            terminate: async () => {},
          } as unknown as SubprocessHandle
        }
        if (argv[1] === 'auth') {
          return {
            stdin: undefined,
            stdout: new PassThrough(),
            done: Promise.resolve({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
            collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
            terminate: async () => {},
          } as unknown as SubprocessHandle
        }
        const stdin = new PassThrough()
        const stdout = new PassThrough()
        let resolveDone!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
          resolveDone = r
        })
        const terminate = async (): Promise<void> => {
          stdout.destroy(new Error('probe terminated'))
          resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
        }
        stdin.once('data', () => {
          if (failRead) {
            stdout.destroy(new Error('probe read failed'))
            resolveDone({ exitCode: 1, signal: null, stdout: '', stderr: '' })
            return
          }
          writeCatalog(stdout)
        })
        return { stdin, stdout, done, terminate } as unknown as SubprocessHandle
      },
    }
    return runtime as unknown as SubprocessRuntime
  }

  it('keeps a collected claude catalog when terminate rejects the stdout read', async () => {
    const runtime = claudeProbeRuntime((stdout) => {
      stdout.write(`${JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          response: {
            commands: [{ name: 'align', description: 'Project skill', builtin: false }],
            models: [{ id: 'opus', display_name: 'Opus' }],
          },
        },
      })}\n`)
    }, false)
    const result = await new ClaudeCodeAdapter().probe(runtime)
    expect(result.available).toBe(true)
    expect(result.commands).toEqual([{ name: 'align', description: 'Project skill', source: 'custom' }])
    expect(result.probeError).toBeUndefined()
  })

  it('reports an unrelated claude catalog read failure as probeError', async () => {
    const runtime = claudeProbeRuntime(() => {}, true)
    const result = await new ClaudeCodeAdapter().probe(runtime)
    expect(result.available).toBe(true)
    expect(result.commands).toEqual([])
    expect(result.probeError).toBe('probe read failed')
  })
})

describe('live steering adapters', () => {
  it('Claude keeps its stream-json process alive until the steered turn finishes', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const wroteFrames: string[] = []
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      doneResolve = resolve
    })
    const initialSeen = Promise.withResolvers<void>()
    let steered = false
    let buf = ''
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (line === '') continue
        wroteFrames.push(line)
        const frame = JSON.parse(line) as { type?: string; uuid?: string }
        if (frame.type !== 'user') continue
        if (!steered) {
          stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-steer-session' })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'partial' }] },
          })}\n`)
          initialSeen.resolve()
          continue
        }
        // Simulate steering written during pure text generation: the current
        // turn ends first, then the CLI starts a new turn for the steered input.
        stdout.write(`${JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'first answer',
          session_id: 'claude-steer-session',
        })}\n`)
        setTimeout(() => {
          stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-steer-session' })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'user',
            isReplay: true,
            uuid: frame.uuid,
            message: { role: 'user', content: 'change direction' },
          })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'steered answer' }] },
          })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: 'steered answer',
            session_id: 'claude-steer-session',
          })}\n`)
        }, 10)
      }
    })
    stdin.once('finish', () => {
      stdout.end()
      doneResolve({ exitCode: 0, signal: null })
    })
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/claude',
      spawn: () => ({
        stdin,
        stdout,
        done,
        collected: { stderr: { readFrom: () => ({ text: '' }) } },
        terminate: () => {
          stdout.end()
          doneResolve({ exitCode: null, signal: 'SIGTERM' })
        },
      }),
    } as unknown as SubprocessRuntime

    let steerHandler: ExternalSteerHandler | undefined
    const steerReady = Promise.withResolvers<ExternalSteerHandler>()
    const adapter = new ClaudeCodeAdapter([], { steerSettleMs: 1_000 })
    const run = adapter.runTurn(fakeSubprocess, {
      prompt: 'start work',
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
      registerSteer: (handler) => {
        steerHandler = handler
        steerReady.resolve(handler)
      },
    })
    await initialSeen.promise
    await steerReady.promise
    steered = true
    expect(await steerHandler!({ prompt: 'change direction' })).toBe(true)
    const outcome = await run
    expect(outcome.externalSessionId).toBe('claude-steer-session')
    expect(outcome.finalText).toBe('steered answer')
    const userFrames = wroteFrames
      .map(line => JSON.parse(line) as { type?: string; uuid?: string; message?: { content: Array<{ text?: string }> } })
      .filter(frame => frame.type === 'user')
    expect(userFrames).toHaveLength(2)
    expect(userFrames[1]?.uuid).toEqual(expect.any(String))
    expect(userFrames[1]?.message?.content[0]?.text).toBe('change direction')
  })

  it('Pi RPC forwards live steer commands and waits for the steered run to settle', async () => {
    const spawnArgvs: string[][] = []
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const wroteFrames: Array<Record<string, unknown>> = []
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      doneResolve = resolve
    })
    const promptSeen = Promise.withResolvers<void>()
    let buf = ''
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (line === '') continue
        const frame = JSON.parse(line) as { type?: string; id?: string; message?: string }
        wroteFrames.push(frame as Record<string, unknown>)
        if (frame.type === 'prompt') {
          promptSeen.resolve()
        } else if (frame.type === 'steer') {
          stdout.write(`${JSON.stringify({ type: 'response', id: frame.id, command: 'steer', success: true })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'message_update',
            assistantMessageEvent: { type: 'text_delta', delta: 'steered answer' },
          })}\n`)
          stdout.write(`${JSON.stringify({
            type: 'agent_end',
            messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'steered answer' }] }],
          })}\n`)
        }
      }
    })
    stdin.once('finish', () => {
      stdout.end()
      doneResolve({ exitCode: 0, signal: null })
    })
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/pi',
      spawn: (spec: { argv: string[] }) => {
        spawnArgvs.push([...spec.argv])
        return {
          stdin,
          stdout,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            stdout.end()
            doneResolve({ exitCode: null, signal: 'SIGTERM' })
          },
        }
      },
    } as unknown as SubprocessRuntime

    let steerHandler: ExternalSteerHandler | undefined
    const steerReady = Promise.withResolvers<ExternalSteerHandler>()
    const adapter = new PiAdapter()
    const run = adapter.runTurn(fakeSubprocess, {
      prompt: 'start work',
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
      registerSteer: (handler) => {
        steerHandler = handler
        steerReady.resolve(handler)
      },
    })
    await promptSeen.promise
    await steerReady.promise
    expect(await steerHandler!({ prompt: 'change direction' })).toBe(true)
    const outcome = await run
    expect(spawnArgvs[0]).toEqual(expect.arrayContaining(['--mode', 'rpc']))
    expect(outcome.finalText).toBe('steered answer')
    expect(wroteFrames.find(frame => frame['type'] === 'steer')).toMatchObject({
      type: 'steer',
      message: 'change direction',
    })
  })

  it('Codex app-server forwards turn/steer with the expected active turn id', async () => {
    const sharedHome = mkdtempSync(join(tmpdir(), 'codex-live-steer-home-'))
    const clientRequests: Array<{ method?: string; params?: Record<string, unknown> }> = []
    const turnStarted = Promise.withResolvers<void>()
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/codex',
      spawn: () => {
        const clientToAgent = new PassThrough()
        const agentToClient = new PassThrough()
        let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          doneResolve = resolve
        })
        let buf = ''
        clientToAgent.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8')
          let nl = buf.indexOf('\n')
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            nl = buf.indexOf('\n')
            if (line === '') continue
            const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
            if (msg.method !== undefined) clientRequests.push({ method: msg.method, ...(msg.params === undefined ? {} : { params: msg.params }) })
            if (msg.method === 'initialize') {
              agentToClient.write(`${JSON.stringify({ id: msg.id, result: { userAgent: 'codex-test' } })}\n`)
            } else if (msg.method === 'thread/start') {
              agentToClient.write(`${JSON.stringify({ id: msg.id, result: { thread: { id: 'thr-live' } } })}\n`)
            } else if (msg.method === 'turn/start') {
              agentToClient.write(`${JSON.stringify({ id: msg.id, result: { turn: { id: 'turn-live' } } })}\n`)
              agentToClient.write(`${JSON.stringify({ method: 'turn/started', params: { threadId: 'thr-live', turn: { id: 'turn-live' } } })}\n`)
              turnStarted.resolve()
            } else if (msg.method === 'turn/steer') {
              agentToClient.write(`${JSON.stringify({ id: msg.id, result: {} })}\n`)
              agentToClient.write(`${JSON.stringify({
                method: 'item/agentMessage/delta',
                params: { threadId: 'thr-live', turnId: 'turn-live', itemId: 'm1', delta: 'steered answer' },
              })}\n`)
              agentToClient.write(`${JSON.stringify({
                method: 'item/completed',
                params: { threadId: 'thr-live', turnId: 'turn-live', item: { id: 'm1', type: 'agentMessage', text: 'steered answer', phase: 'final_answer' } },
              })}\n`)
              agentToClient.write(`${JSON.stringify({
                method: 'turn/completed',
                params: { threadId: 'thr-live', turn: { id: 'turn-live', status: 'completed' } },
              })}\n`)
            }
          }
        })
        clientToAgent.once('finish', () => {
          agentToClient.end()
          doneResolve({ exitCode: 0, signal: null })
        })
        return {
          stdin: clientToAgent,
          stdout: agentToClient,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            agentToClient.end()
            doneResolve({ exitCode: null, signal: 'SIGTERM' })
          },
        }
      },
    } as unknown as SubprocessRuntime

    try {
      let steerHandler: ExternalSteerHandler | undefined
      const steerReady = Promise.withResolvers<ExternalSteerHandler>()
      const adapter = new CodexAdapter([], { sharedCodexHome: sharedHome })
      const run = adapter.runTurn(fakeSubprocess, {
        prompt: 'start work',
        cwd: '/tmp',
        permissionPolicy: 'allow',
        signal: new AbortController().signal,
        onEvent: () => {},
        registerSteer: (handler) => {
          steerHandler = handler
          steerReady.resolve(handler)
        },
      })
      await turnStarted.promise
      await steerReady.promise
      expect(await steerHandler!({ prompt: 'change direction' })).toBe(true)
      const outcome = await run
      expect(outcome.finalText).toBe('steered answer')
      expect(clientRequests.find(request => request.method === 'turn/steer')?.params).toMatchObject({
        threadId: 'thr-live',
        expectedTurnId: 'turn-live',
        input: [{ type: 'text', text: 'change direction' }],
      })
    } finally {
      rmSync(sharedHome, { recursive: true, force: true })
    }
  })
})

describe('ACP live steering', () => {
  it('cancels the active ACP prompt and runs the steered input in the same session and process', async () => {
    const clientToAgent = new PassThrough()
    const agentToClient = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
      doneResolve = resolve
    })
    const prompts: string[] = []
    const firstPromptSeen = Promise.withResolvers<void>()
    let pendingPromptId: unknown
    let spawnCount = 0
    let buf = ''
    clientToAgent.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (line === '') continue
        const msg = JSON.parse(line) as {
          id?: unknown
          method?: string
          params?: { sessionId?: string; prompt?: Array<{ type?: string; text?: string }> }
        }
        if (msg.method === 'initialize') {
          agentToClient.write(`${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } },
          })}\n`)
        } else if (msg.method === 'session/new') {
          agentToClient.write(`${JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { sessionId: 'acp-steer-session' },
          })}\n`)
        } else if (msg.method === 'session/prompt') {
          const text = (msg.params?.prompt ?? []).filter(block => block.type === 'text').map(block => block.text ?? '').join('')
          prompts.push(text)
          if (prompts.length === 1) {
            pendingPromptId = msg.id
            firstPromptSeen.resolve()
          } else {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-steer-session',
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'steered answer' } },
              },
            })}\n`)
            agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`)
          }
        } else if (msg.method === 'session/cancel') {
          if (pendingPromptId !== undefined) {
            agentToClient.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: pendingPromptId,
              result: { stopReason: 'cancelled' },
            })}\n`)
            pendingPromptId = undefined
          }
        } else if (msg.id !== undefined) {
          agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`)
        }
      }
    })
    clientToAgent.once('finish', () => {
      agentToClient.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/agy',
      spawn: () => {
        spawnCount += 1
        return {
          stdin: clientToAgent,
          stdout: agentToClient,
          done,
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          terminate: () => {
            agentToClient.end()
            doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        }
      },
    } as unknown as SubprocessRuntime

    let steerHandler: ExternalSteerHandler | undefined
    const steerReady = Promise.withResolvers<ExternalSteerHandler>()
    const adapter = new AgyAdapter()
    const run = adapter.runTurn(fakeSubprocess, {
      prompt: 'start work',
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
      registerSteer: (handler) => {
        steerHandler = handler
        steerReady.resolve(handler)
      },
    })
    await firstPromptSeen.promise
    await steerReady.promise
    expect(await steerHandler!({ prompt: 'change direction' })).toBe(true)
    const outcome = await run
    expect(outcome.finalText).toBe('steered answer')
    expect(prompts).toEqual(['start work', 'change direction'])
    expect(spawnCount).toBe(1)
    await adapter.dispose()
  })
})

describe('Claude live steering delivery confirmation', () => {
  it('resolves a steered message as rejected when the CLI reports message_undelivered', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let doneResolve!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
      doneResolve = resolve
    })
    const initialSeen = Promise.withResolvers<void>()
    let userFrames = 0
    let buf = ''
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl = buf.indexOf('\n')
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        nl = buf.indexOf('\n')
        if (line === '') continue
        const frame = JSON.parse(line) as { type?: string }
        if (frame.type !== 'user') continue
        userFrames += 1
        if (userFrames === 1) {
          initialSeen.resolve()
        } else {
          stdout.write(`${JSON.stringify({
            type: 'result',
            subtype: 'success',
            is_error: false,
            result: 'first answer',
            session_id: 'claude-undelivered',
            message_undelivered: 'session_not_opened',
          })}\n`)
        }
      }
    })
    stdin.once('finish', () => {
      stdout.end()
      doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
    })
    const fakeSubprocess = {
      resolveExecutable: async () => '/usr/local/bin/claude',
      spawn: () => ({
        stdin,
        stdout,
        done,
        collected: { stderr: { readFrom: () => ({ text: '' }) } },
        terminate: () => {
          stdout.end()
          doneResolve({ exitCode: 0, signal: null, stdout: '', stderr: '' })
        },
      }),
    } as unknown as SubprocessRuntime

    let steerHandler: ExternalSteerHandler | undefined
    const steerReady = Promise.withResolvers<ExternalSteerHandler>()
    const adapter = new ClaudeCodeAdapter([], { steerSettleMs: 1_000 })
    const run = adapter.runTurn(fakeSubprocess, {
      prompt: 'start work',
      cwd: '/tmp',
      permissionPolicy: 'allow',
      signal: new AbortController().signal,
      onEvent: () => {},
      registerSteer: (handler) => {
        steerHandler = handler
        steerReady.resolve(handler)
      },
    })
    await initialSeen.promise
    await steerReady.promise
    expect(await steerHandler!({ prompt: 'change direction' })).toBe(false)
    const outcome = await run
    expect(outcome.finalText).toBe('first answer')
  })
})
