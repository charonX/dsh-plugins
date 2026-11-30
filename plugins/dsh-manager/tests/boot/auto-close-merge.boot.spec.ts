/**
 * Boot-tier spec for the `closePolicy: auto` landing gate: a code flow closes
 * itself only after a human approved `local_merge_branch` into the integration
 * branch. The approval is the acceptance; no second review attention is minted.
 */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, expect, test, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const execFileAsync = promisify(execFile)
const home = await mkdtemp(join(tmpdir(), 'dsh-auto-merge-'))
const repoDir = await mkdtemp(join(tmpdir(), 'dsh-auto-merge-repo-'))

async function git(cwd: string, ...args: string[]): Promise<string> {
  const res = await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } })
  return res.stdout.trim()
}

function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallsResponse(calls: { name: string; args: unknown }[]): StreamChunk[] {
  return [
    ...calls.flatMap((call, index) => {
      const callId = ToolCallId(`call-${index + 1}`)
      const argumentsJson = JSON.stringify(call.args)
      return [
        { type: 'block-start', index, blockType: 'tool-call' } as StreamChunk,
        { type: 'tool-call-delta', index, id: callId, name: call.name, argumentsDelta: argumentsJson } as StreamChunk,
        { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: call.name, arguments: argumentsJson } } as StreamChunk,
      ]
    }),
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

class MergeAdapter extends LlmAdapter {
  private dispatches = 0
  private implemented = false

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    if (last === undefined) {
      for (const c of textResponse('done')) yield c
      return
    }
    const tail = JSON.stringify(options.messages.slice(-2))
    if (JSON.stringify(last).includes('Generate the session title')) {
      for (const c of textResponse('Title')) yield c
      return
    }
    if (last.role === 'user' && tail.includes('Route ticket ')) {
      for (const c of toolCallsResponse([{ name: 'record_route', args: { flowId: 'merge-flow', rationale: 'code change' } }])) yield c
      return
    }
    if (last.role === 'user' && tail.includes('工单 ticket-')) {
      this.dispatches += 1
      if (this.dispatches === 1) {
        for (const c of toolCallsResponse([{
          name: 'bash',
          args: { command: 'printf "merged\\n" >> landed.txt && git add landed.txt && git commit -m "feat: land through test"' },
        }])) yield c
        return
      }
      for (const c of toolCallsResponse([{
        name: 'local_merge_branch',
        args: { targetBranch: 'test', strategy: 'merge-commit' },
      }])) yield c
      return
    }
    if (last.role === 'tool') {
      if (this.dispatches === 1 && !this.implemented) {
        this.implemented = true
        for (const c of toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'implementation committed' } }])) yield c
        return
      }
      if (this.dispatches === 2) {
        for (const c of toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'merged into test after approval' } }])) yield c
        return
      }
    }
    for (const c of textResponse('done')) yield c
  }
}

async function waitUntilService(ctx: Context, name: string, timeoutMs = 30_000): Promise<void> {
  const reflect = (ctx as unknown as { reflect: { get(name: string, strict?: boolean): unknown } }).reflect
  const deadline = Date.now() + timeoutMs
  while (reflect.get(name, true) === undefined) {
    if (Date.now() > deadline) throw new Error(`service ${name} timeout`)
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}

afterAll(async () => {
  for (const dir of [home, repoDir]) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

test('auto close waits for the merge approval and ends the ticket on approval', async () => {
  await git(repoDir, 'init', '-b', 'main')
  await git(repoDir, 'config', 'user.email', 'test@example.com')
  await git(repoDir, 'config', 'user.name', 'Test User')
  await writeFile(join(repoDir, 'AGENTS.md'), '# Repo\nLand via local_merge_branch into test.\n', 'utf8')
  await git(repoDir, 'add', 'AGENTS.md')
  await git(repoDir, 'commit', '-m', 'seed repo')
  await git(repoDir, 'branch', 'test')

  const overlayPath = join(home, 'auto-merge.patch.yml')
  await writeFile(overlayPath, [
    '- id: webserver',
    '  config:',
    '    host: 127.0.0.1',
    '    port: 3112',
    '    compression: gzip',
    '    compressionLevel: 1',
    '    compressionThresholdBytes: 1024',
    '- insert:',
    '    - id: dsh-manager',
    '      name: "@charonx/dsh-manager"',
    '      config:',
    '        steward:',
    '          provider: mock',
    '          model: steward-test',
    '          tickMs: 400',
    '        executor:',
    '          provider: mock',
    '          model: executor-test',
    '          maxConcurrent: 1',
    '          tickMs: 250',
    '          turnTimeoutMs: 30000',
    `          cwd: ${JSON.stringify(repoDir)}`,
    '',
  ].join('\n'))

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], new MergeAdapter())
    const yamlPath = ctx.dshManagerTeamConfig.status().filePath
    await writeFile(yamlPath, [
      'version: 3',
      'flows:',
      '  - id: merge-flow',
      '    name: Merge Flow',
      '    when: code work whose merge approval is the acceptance gate',
      '    workspaceMode: worktree',
      '    closePolicy: auto',
      '    enabled: true',
      '    steps:',
      '      - id: implement',
      '        name: Implement',
      '        skills: []',
      '        goal: implement and commit the change',
      '      - id: ship',
      '        name: Ship',
      '        skills: []',
      '        goal: land the branch by merging into test',
      '',
    ].join('\n'), 'utf8')
    await ctx.dshManagerTeamConfig.reloadFromDisk()

    const workspace = await ctx.workspaceRegistry.create(repoDir, 'Auto Merge')
    const createTool = ctx.tools.get('dsh_manager_create_ticket')
    const created = await createTool!.execute({
      title: 'Merge gated change',
      description: 'Implement then merge into test with human approval',
      projectId: workspace.id,
      mode: 'direct',
    }, {} as never) as { ticketId: string; routed: boolean }
    expect(created.routed).toBe(true)

    let approvalId = ''
    let approvalQuestion = ''
    await vi.waitFor(async () => {
      const all = (await ctx.dshManagerBoard.ticketList()).tickets
      const ship = all.find(t => t.flow?.stageIndex === 1)
      expect(ship).toBeDefined()
      const views = (await ctx.dshManagerExecutor.attentionList({ ticketId: ship!.id })).attentions
      const pending = views.find(v => v.status === 'pending' && v.kind === 'approval')
      expect(pending?.action?.tool).toBe('local_merge_branch')
      expect(pending?.action?.category).toBe('merge-mr')
      approvalId = pending!.id
      approvalQuestion = pending!.question
    }, { timeout: 30_000 })
    expect(approvalQuestion).toContain('into "test"')

    await ctx.dshManagerExecutor.answerAttention({ attentionId: approvalId, answer: 'approved' })
    await vi.waitFor(async () => {
      const all = (await ctx.dshManagerBoard.ticketList()).tickets
      const ship = all.find(t => t.flow?.stageIndex === 1)
      expect(ship?.state).toBe('ended')
    }, { timeout: 30_000 })

    const all = (await ctx.dshManagerBoard.ticketList()).tickets
    const ship = all.find(t => t.flow?.stageIndex === 1)!
    const views = (await ctx.dshManagerExecutor.attentionList({ ticketId: ship.id })).attentions
    expect(views.filter(v => v.status === 'pending' && v.kind === 'review')).toHaveLength(0)
    expect(await git(repoDir, 'branch', '--list', 'test')).toContain('test')
  } finally {
    await ctx.fiber.dispose()
  }
}, 180_000)
