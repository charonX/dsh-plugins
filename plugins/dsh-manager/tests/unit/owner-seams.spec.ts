import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { afterAll, describe, expect, test, vi } from 'vitest'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DshManagerBoard } from '../../src/index.ts'
import { DshManagerEffects } from '../../src/effects-service.ts'
import { DshManagerExecutor } from '../../src/executor-service.ts'
import { DshManagerFlow } from '../../src/flow-service.ts'
import { DshManagerIm } from '../../src/im-bridge-service.ts'
import { DshManagerNotifications } from '../../src/notifications-service.ts'
import { DshManagerOwner } from '../../src/owner/owner-service.ts'
import { DshManagerSources } from '../../src/sources-service.ts'
import { DshManagerSteward } from '../../src/steward-service.ts'
import { DshManagerTeamConfig } from '../../src/team-config-service.ts'
import { DshManagerSettings } from '../../src/settings-service.ts'
import { DshManagerConnections } from '../../src/connections-service.ts'
import { DshManagerMappings } from '../../src/mappings-service.ts'
import { DshManagerChannel } from '../../src/channel-service.ts'
import { buildStewardBatchEvalPrompt } from '../../src/prompt/prompt-builder.ts'
import { askAttention } from '../../src/attention/attention-core.ts'

const tempDirs: string[] = []

afterAll(async () => {
  await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true }).catch(() => {})))
})

async function makeStubServices(ctx: Context, options: {
  readonly workspacePath: string
  readonly projectId: string
  readonly followed?: { sessionId: string; text: string }[]
  readonly createdCwd?: string[]
}) {
  const followed = options.followed ?? []
  const createdCwd = options.createdCwd ?? []
  const sessions = new Map<string, {
    id: string
    header: { cwd: string }
    snapshotEvents: () => unknown[]
    append: () => void
  }>()

  const makeAgentHandle = (sessionId: string, cwd: string) => {
    sessions.set(sessionId, {
      id: sessionId,
      header: { cwd },
      snapshotEvents: () => [{ type: 'turn/end', data: { reason: { kind: 'completed' } } }],
      append: () => {},
    })
    return {
      agent: {
        id: sessionId,
        followup: (msg: { content: { type: string; text?: string }[] }) => {
          const text = msg.content.map(c => c.text ?? '').join('')
          followed.push({ sessionId, text })
        },
        whenIdle: async () => {},
      },
      dispose: async () => {},
    }
  }

  const provideSvc = async (name: string, value: Record<string, unknown>) => {
    class Stub extends Service {
      constructor(c: Context) {
        super(c, name as never)
        Object.assign(this, value)
      }
    }
    await ctx.plugin(Stub)
  }

  await provideSvc('agents', {
    create: async ({ sessionId, meta }: { sessionId: string; meta?: { cwd?: string } }) => {
      createdCwd.push(meta?.cwd ?? '')
      return makeAgentHandle(sessionId, meta?.cwd ?? options.workspacePath)
    },
    resume: async () => { throw new Error('no stored session') },
  })

  await provideSvc('agentPresets', {
    register: async () => () => {},
    mount: async () => {},
  })

  await provideSvc('sessions', {
    get: (id: string) => sessions.get(id),
  })

  await provideSvc('sandboxPolicy', {
    registerWritableRoot: () => () => {},
  })

  await provideSvc('workspaceRegistry', {
    get: (id: string) => id === options.projectId
      ? { id: options.projectId, title: 'home-repos', path: options.workspacePath, attachSession: async () => {} }
      : undefined,
    list: () => [{ id: options.projectId, title: 'home-repos', path: options.workspacePath }],
  })

  await provideSvc('workingDirectory', {
    set: async (agent: { id: string }, target: string) => {
      const sess = sessions.get(agent.id)
      if (sess) sess.header.cwd = target
      return target
    },
  })

  await provideSvc('subprocess', {
    resolveExecutable: async (bin: string) => bin,
    spawn: ({ argv, cwd }: { argv: string[]; cwd: string }) => {
      const [cmd, ...rest] = argv
      let exitCode = 0
      let stdout = ''
      let stderr = ''
      try {
        stdout = execFileSync(cmd!, rest, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (err: unknown) {
        const e = err as { status?: number; stdout?: string; stderr?: string }
        exitCode = e.status ?? 1
        stdout = e.stdout ?? ''
        stderr = e.stderr ?? ''
      }
      return {
        done: Promise.resolve({ exitCode }),
        collected: {
          stdout: { readFrom: () => ({ text: stdout, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, lossy: false }) },
        },
      }
    },
  })

  await provideSvc('llm', {
    listProviders: () => [],
    listModels: () => [],
  })

  await provideSvc('workspaceChanges', {
    diff: async () => undefined,
  })

  await provideSvc('credentials', {
    get: async () => undefined,
    set: async () => {},
    delete: async () => {},
  })

  return { sessions }
}

async function bootHarnessBoard(baseDir: string, followed: { sessionId: string; text: string }[] = [], createdCwd: string[] = []) {
  const workspacePath = join(baseDir, 'ws')
  const scratchTasks = join(workspacePath, 'scratch', 'tasks')
  const repoRoot = join(workspacePath, 'repos', 'dsh')
  await mkdir(scratchTasks, { recursive: true })
  await mkdir(repoRoot, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoRoot })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoRoot })
  await writeFile(join(repoRoot, 'README.md'), 'init\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: repoRoot })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot })

  const ctx = new Context()
  const storageDir = join(baseDir, 'storage')
  await mkdir(storageDir, { recursive: true })
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(storageDir)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  class StorageDomainStub extends Service {
    constructor(c: Context) {
      super(c, 'storageDomain' as never)
    }
    open(spec: Parameters<DomainFacility['open']>[0]) {
      return facility.open(spec)
    }
  }
  await ctx.plugin(StorageDomainStub)
  ctx.effect(() => async () => {
    await facility.closeAll()
    await backend.close()
  })

  await makeStubServices(ctx, { workspacePath, projectId: 'proj-1', followed, createdCwd })

  await ctx.plugin(DshManagerEffects)
  await ctx.plugin(DshManagerConnections)
  await ctx.plugin(DshManagerMappings)
  await ctx.plugin(DshManagerSources)
  await ctx.plugin(DshManagerNotifications)
  await ctx.plugin(DshManagerChannel)
  await ctx.plugin(DshManagerSettings)
  await ctx.plugin(DshManagerTeamConfig, { filePath: join(baseDir, 'team-config.yaml'), playbookCwd: workspacePath })
  await ctx.plugin(DshManagerFlow, { playbookCwd: workspacePath })
  await ctx.plugin(DshManagerBoard, { flowsCwd: workspacePath })
  await ctx.plugin(DshManagerOwner)
  await ctx.plugin(DshManagerSteward, { tickMs: 60_000 })
  await ctx.plugin(DshManagerExecutor, { tickMs: 60_000, cwd: workspacePath })
  await ctx.plugin(DshManagerIm)
  const required = ['storageDomain', 'dshManagerConnections', 'dshManagerSources', 'dshManagerBoard', 'dshManagerOwner', 'dshManagerExecutor', 'dshManagerSteward', 'dshManagerIm']
  const deadline = Date.now() + 2_000
  while (required.some(k => ctx.get(k as never) === undefined)) {
    if (Date.now() > deadline) {
      const missing = required.filter(k => ctx.get(k as never) === undefined)
      throw new Error(`services did not mount: ${missing.join(', ')}`)
    }
    await new Promise(r => setTimeout(r, 20))
  }

  return { ctx, workspacePath, repoRoot, scratchTasks }
}

describe('dsh-manager owner seams', () => {
  test('AC1+AC2: answerAttention and continueTicket on owner tickets route to DshManagerOwner instead of spawning legacy dispatches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'owner-seams-1-'))
    tempDirs.push(dir)
    const followed: { sessionId: string; text: string }[] = []
    const { ctx, workspacePath } = await bootHarnessBoard(dir, followed)
    try {
      const ticket = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Owner routing test',
        scope: '仅改动 repos/dsh/README.md',
        projectId: 'proj-1',
      }, Date.now())

      await ctx.dshManagerOwner.startTicket(ticket.id)
      await vi.waitFor(() => {
        const view = ctx.dshManagerBoard.ticketView(ticket.id)
        expect(view?.ownerSessionId).toBe(`dsh-manager-owner-${ticket.id}`)
        expect(view?.ownerPhase).toBe('awaiting_children')
      }, { timeout: 5_000 })

      const detail = await ctx.dshManagerExecutor.ticketDetail({ ticketId: ticket.id })
      expect(detail.ticket.ownerSessionId).toBe(`dsh-manager-owner-${ticket.id}`)
      expect(detail.events?.some(event => event.code === 'owner-started')).toBe(true)
      const wt = await ctx.dshManagerExecutor.ticketWorktree({ ticketId: ticket.id })
      expect(wt.worktree?.exists).toBe(true)

      const ask = await askAttention(ctx.dshManagerBoard.attentionStore(), {
        ticketId: ticket.id,
        dispatchId: '',
        question: '请选择方案 A 或 B？',
      }, Date.now())

      await ctx.dshManagerExecutor.answerAttention({ attentionId: ask.id, answer: '选 A' })
      await new Promise(r => setTimeout(r, 50))

      const dispatches = (await ctx.dshManagerExecutor.dispatchList({ ticketId: ticket.id })).dispatches
      expect(dispatches).toHaveLength(0)
      expect(followed.some(f => f.sessionId === `dsh-manager-owner-${ticket.id}` && f.text.includes('选 A'))).toBe(true)

      const cont = await ctx.dshManagerExecutor.continueTicket({ ticketId: ticket.id, text: '补充跑一下 smoke' })
      expect(cont.ok).toBe(true)
      expect((await ctx.dshManagerExecutor.dispatchList({ ticketId: ticket.id })).dispatches).toHaveLength(0)
      expect(followed.some(f => f.sessionId === `dsh-manager-owner-${ticket.id}` && f.text.includes('补充跑一下 smoke'))).toBe(true)

      const taskScratch = join(workspacePath, 'scratch', 'tasks', ticket.id)
      await writeFile(join(taskScratch, 'verdict.md'), 'VERDICT: PASS\nall ok\n', 'utf8')
      const finished = await ctx.dshManagerOwner.finishTicketFromOwner(ticket.id, 'done')
      expect(finished.closed).toBe(false)
      await new Promise(r => setTimeout(r, 20))
      expect(ctx.dshManagerBoard.ticketView(ticket.id)?.ownerPhase).toBe('closed')

      const pendingClose = (await ctx.dshManagerExecutor.attentionList({ ticketId: ticket.id })).attentions
        .find(a => a.status === 'pending')
      expect(pendingClose?.kind).toBe('review')

      await ctx.dshManagerExecutor.answerAttention({ attentionId: pendingClose!.id, answer: 'rejected: 补充一条边界用例' })
      expect(ctx.dshManagerBoard.ticketView(ticket.id)?.state).not.toBe('ended')
      expect(followed.some(f => f.sessionId === `dsh-manager-owner-${ticket.id}` && f.text.includes('补充一条边界用例'))).toBe(true)

      const finishedAgain = await ctx.dshManagerOwner.finishTicketFromOwner(ticket.id, 'done v2')
      expect(finishedAgain.closed).toBe(false)
      const pendingClose2 = (await ctx.dshManagerExecutor.attentionList({ ticketId: ticket.id })).attentions
        .find(a => a.status === 'pending')
      expect(pendingClose2?.kind).toBe('review')

      await ctx.dshManagerExecutor.answerAttention({ attentionId: pendingClose2!.id, answer: 'approved' })
      expect(ctx.dshManagerBoard.ticketView(ticket.id)?.state).toBe('ended')
      expect((await ctx.dshManagerExecutor.dispatchList({ ticketId: ticket.id })).dispatches).toHaveLength(0)
      const endedDetail = await ctx.dshManagerExecutor.ticketDetail({ ticketId: ticket.id })
      expect(endedDetail.ticket.state).toBe('ended')
      const removedWt = await ctx.dshManagerExecutor.ticketWorktreeRemove({ ticketId: ticket.id })
      expect(typeof removedWt.removed).toBe('boolean')

      const ticketToAbort = await ctx.dshManagerBoard.mintDirectTicket({
        title: '只读排查不要 worktree',
        scope: '只读分析 repos/dsh/README.md，不修改任何代码',
        projectId: 'proj-1',
      }, Date.now() + 2)
      await ctx.dshManagerOwner.startTicket(ticketToAbort.id)
      expect(ctx.dshManagerBoard.ticketRecord(ticketToAbort.id)?.worktree).toBeUndefined()
      await ctx.dshManagerBoard.closeTicket({ ticketId: ticketToAbort.id, reason: 'manual cancel' })
      expect(ctx.dshManagerBoard.ticketView(ticketToAbort.id)?.state).toBe('ended')
      const abortedOwnerState = await readFile(join(workspacePath, 'scratch', 'tasks', ticketToAbort.id, 'owner-state.json'), 'utf8')
      expect(abortedOwnerState).toContain('"phase": "closed"')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test('AC4+AC5: owner isolates git sub-repo work in a worktree, honors ADR-0018 select_playbook, and unblocks dependsOn tickets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'owner-seams-2-'))
    tempDirs.push(dir)
    const followed: { sessionId: string; text: string }[] = []
    const { ctx, repoRoot, workspacePath } = await bootHarnessBoard(dir, followed)
    try {
      const upstream = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Upstream owner task',
        scope: '仅改动 repos/dsh/README.md',
        projectId: 'proj-1',
      }, Date.now())
      const downstream = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Downstream blocked task',
        scope: '仅改动 repos/dsh/README.md',
        projectId: 'proj-1',
        dependsOn: [upstream.id],
      }, Date.now() + 1)
      const clearedDep = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Cleared dep owner task',
        scope: '仅改动 repos/dsh/README.md',
        projectId: 'proj-1',
        dependsOn: [upstream.id],
      }, Date.now() + 2)

      await ctx.dshManagerSteward.routeDirectTicket(upstream.id)
      const routedDownstream = await ctx.dshManagerSteward.routeDirectTicket(downstream.id)
      expect(routedDownstream).toBe(false)
      expect(ctx.dshManagerBoard.ticketRecord(downstream.id)?.ownerSessionId).toBeUndefined()
      await ctx.dshManagerSteward.routeDirectTicket(clearedDep.id)

      await vi.waitFor(() => {
        const up = ctx.dshManagerBoard.ticketRecord(upstream.id)
        expect(up?.worktree?.path).toBeDefined()
        expect(existsSync(up!.worktree!.path!)).toBe(true)
        const seedPrompt = followed.find(f => f.sessionId === `dsh-manager-owner-${upstream.id}`)?.text ?? ''
        expect(seedPrompt).toContain('select_playbook')
      }, { timeout: 10_000 })

      const upWorktree = ctx.dshManagerBoard.ticketRecord(upstream.id)!.worktree!
      expect(upWorktree.repoRoot).toBe(repoRoot)
      expect(upWorktree.path).toContain('.dsh-worktrees')

      await ctx.dshManagerBoard.setTicketDependencies({ ticketId: clearedDep.id, dependsOn: [] })
      await vi.waitFor(() => {
        expect(ctx.dshManagerBoard.ticketRecord(clearedDep.id)?.ownerSessionId).toBe(`dsh-manager-owner-${clearedDep.id}`)
      }, { timeout: 10_000 })
      expect((await ctx.dshManagerExecutor.dispatchList({ ticketId: clearedDep.id })).dispatches).toHaveLength(0)

      await writeFile(join(workspacePath, 'scratch', 'tasks', upstream.id, 'verdict.md'), 'VERDICT: PASS\nok\n', 'utf8')
      await ctx.dshManagerBoard.finishTicket(upstream.id, Date.now())

      await vi.waitFor(() => {
        const down = ctx.dshManagerBoard.ticketRecord(downstream.id)
        expect(down?.ownerSessionId).toBe(`dsh-manager-owner-${downstream.id}`)
        expect(down?.worktree?.path).toBeDefined()
      }, { timeout: 10_000 })
      expect((await ctx.dshManagerExecutor.dispatchList({ ticketId: downstream.id })).dispatches).toHaveLength(0)
      await vi.waitFor(() => {
        expect(ctx.dshManagerBoard.ticketView(downstream.id)?.ownerPhase).toBe('awaiting_children')
        expect(ctx.dshManagerBoard.ticketView(clearedDep.id)?.ownerPhase).toBe('awaiting_children')
      }, { timeout: 5_000 })

      const im = ctx.get('dshManagerIm') as unknown as {
        createTicketTool: () => {
          execute: (args: Record<string, unknown>, exec?: unknown) => Promise<{ submitted: boolean; ticketId?: string }>
        }
      }
      const tool = im.createTicketTool()
      const created = await tool.execute({
        title: 'Direct handoff snapshot check',
        description: 'Check repos/dsh/README.md',
        projectId: 'proj-1',
        mode: 'direct',
      }, {
        agent: {
          id: 'src-session-1',
          session: {
            header: { cwd: workspacePath },
            snapshotEvents: () => [
              { type: 'user/message', data: { content: [{ type: 'text', text: '先在主会话对齐好了范围' }] } },
              { type: 'assistant/message', data: { content: [{ type: 'text', text: '收到，准备交接给工单执行' }] } },
            ],
          },
        },
      })
      expect(created.submitted).toBe(true)
      expect(created.ticketId).toBeDefined()
      const snapPath = join(workspacePath, 'scratch', 'tasks', created.ticketId!, 'source-context.md')
      expect(existsSync(snapPath)).toBe(true)
      expect(await readFile(snapPath, 'utf8')).toContain('先在主会话对齐好了范围')
      await vi.waitFor(() => {
        expect(ctx.dshManagerBoard.ticketView(created.ticketId!)?.ownerPhase).toBe('awaiting_children')
      }, { timeout: 5_000 })
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test('F-04: closeTicket while startTicket awaits agents.create prevents resurrection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'owner-seams-race-'))
    tempDirs.push(dir)
    const followed: { sessionId: string; text: string }[] = []
    const { ctx, workspacePath } = await bootHarnessBoard(dir, followed)
    try {
      let releaseCreate!: () => void
      const createGate = new Promise<void>(resolve => { releaseCreate = resolve })
      const originalCreate = ctx.agents.create.bind(ctx.agents)
      let disposedOnCancel = false
      ;(ctx.agents as { create: typeof ctx.agents.create }).create = async (input) => {
        await createGate
        const handle = await originalCreate(input)
        return {
          agent: handle.agent,
          dispose: async () => {
            disposedOnCancel = true
            await handle.dispose()
          },
        }
      }

      const ticket = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'In-flight abort race',
        scope: '只读分析 repos/dsh/README.md，不修改任何代码',
        projectId: 'proj-1',
      }, Date.now())

      const startPromise = ctx.dshManagerOwner.startTicket(ticket.id)
      await new Promise(r => setTimeout(r, 20))
      const closePromise = ctx.dshManagerBoard.closeTicket({ ticketId: ticket.id, reason: 'aborted mid-start' })
      releaseCreate()
      await Promise.all([startPromise, closePromise])

      expect(disposedOnCancel).toBe(true)
      expect(ctx.dshManagerBoard.ticketRecord(ticket.id)?.state).toBe('ended')
      expect(followed.some(f => f.sessionId === `dsh-manager-owner-${ticket.id}`)).toBe(false)
      const ownerState = await readFile(join(workspacePath, 'scratch', 'tasks', ticket.id, 'owner-state.json'), 'utf8')
      expect(ownerState).toContain('"phase": "closed"')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test('AC6: steward batch prompt and create_ticket description discourage over-splitting & proactive ticket nudging', () => {
    const prompt = buildStewardBatchEvalPrompt({
      items: ['1. thread thr-1', '- [manual-1]'],
      portfolio: [],
      repoContext: [],
    })
    expect(prompt).toContain('dependsOn')
    expect(prompt.toLowerCase()).toMatch(/consolidat|overlapping|same repo|同仓/)

    const registeredTools: { name: string; description: string }[] = []
    const ctx = new Context()
    ctx.provide('storageDomain' as never, { open: async () => ({ table: () => ({ get: () => undefined, put: async () => {} }), close: async () => {} }) } as never)
    ctx.provide('dshManagerNotifications' as never, { registerOutlet: () => () => {} } as never)
    ctx.provide('dshManagerBoard' as never, {} as never)
    ctx.provide('tools' as never, {
      register: (tool: { name: string; description: string }) => {
        registeredTools.push(tool)
        return () => {}
      },
    } as never)
    const im = new DshManagerIm(ctx, {})
    const createTool = (im as unknown as { createTicketTool: () => { name: string; description: string } }).createTicketTool()
    expect(createTool.description).toMatch(/NEVER ask\/nudge/i)
    expect(createTool.description).toMatch(/ONE coordinated ticket/i)
  })

  test('BUGFIX: owner-close reply "关闭吧" finishes ticket without waking owner agent, and delivery failure rolls back pending attention', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'owner-close-fix-'))
    tempDirs.push(dir)
    const followed: { sessionId: string; text: string }[] = []
    const { ctx } = await bootHarnessBoard(dir, followed)
    try {
      const ticketClose = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Owner close via Chinese confirmation',
        scope: '只读检查，不修改代码',
        projectId: 'proj-1',
      }, Date.now())
      const sessionId = `dsh-manager-owner-${ticketClose.id}`
      await ctx.dshManagerBoard.patchTicket(ticketClose.id, { ownerSessionId: sessionId, state: 'attention' })
      const ownedErr = Object.assign(new Error(`session "${sessionId}" is already owned by an active write handle`), {
        name: 'SessionAlreadyOwnedError',
      })
      const createSpy = vi.fn(ctx.agents.create.bind(ctx.agents))
      ;(ctx.agents as unknown as { resume: () => Promise<never>; create: typeof ctx.agents.create }).resume = async () => { throw ownedErr }
      ;(ctx.agents as unknown as { create: typeof ctx.agents.create }).create = createSpy

      const closeAtt = await askAttention(ctx.dshManagerBoard.attentionStore(), {
        ticketId: ticketClose.id,
        dispatchId: '',
        kind: 'question',
        question: 'owner 已完成，验收并关闭工单？',
      }, Date.now())

      const view = await ctx.dshManagerExecutor.answerAttention({
        attentionId: closeAtt.id,
        answer: '关闭吧',
      })
      expect(view.status).toBe('answered')
      expect(ctx.dshManagerBoard.ticketRecord(ticketClose.id)?.state).toBe('ended')

      const ticketRework = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Delivery failure preserves pending attention',
        scope: '只读检查，不修改代码',
        projectId: 'proj-1',
      }, Date.now())
      await ctx.dshManagerBoard.patchTicket(ticketRework.id, {
        ownerSessionId: `dsh-manager-owner-${ticketRework.id}`,
        state: 'attention',
      })
      const failAtt = await askAttention(ctx.dshManagerBoard.attentionStore(), {
        ticketId: ticketRework.id,
        dispatchId: '',
        kind: 'review',
        ref: 'owner-close',
        question: 'owner 已完成，验收并关闭工单？',
      }, Date.now())

      await expect(ctx.dshManagerExecutor.answerAttention({
        attentionId: failAtt.id,
        answer: '请补充回归测试',
      })).rejects.toThrow(/SessionAlreadyOwnedError|already owned/i)

      const rolledBack = ctx.dshManagerBoard.attentionStore().getAttention(failAtt.id)
      expect(rolledBack?.status).toBe('pending')
      expect(rolledBack?.answer).toBeUndefined()
      expect(ctx.dshManagerBoard.ticketRecord(ticketRework.id)?.state).toBe('attention')
      expect(createSpy).not.toHaveBeenCalled()
      const timelineAfterFail = ctx.dshManagerBoard.timelineStore().getTimeline(ticketRework.id)
      expect(timelineAfterFail?.events.some(e => e.id === `attention:${failAtt.id}:answered`)).toBe(false)

      await ctx.dshManagerExecutor.answerAttention({
        attentionId: failAtt.id,
        answer: '关闭吧',
      })
      expect(ctx.dshManagerBoard.ticketRecord(ticketRework.id)?.state).toBe('ended')
      const timelineAfterRetry = ctx.dshManagerBoard.timelineStore().getTimeline(ticketRework.id)
      expect(timelineAfterRetry?.events.find(e => e.id === `attention:${failAtt.id}:answered`)?.body).toBe('关闭吧')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test('BUGFIX: ensureAgent reuses host-live session, switches cwd, and deduplicates grantRoot on repeat calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'owner-host-live-'))
    tempDirs.push(dir)
    const followed: { sessionId: string; text: string }[] = []
    const { ctx, workspacePath } = await bootHarnessBoard(dir, followed)
    try {
      const worktreeDir = await mkdtemp(join(dir, 'wt-'))
      tempDirs.push(worktreeDir)
      const ticket = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Host-owned owner session continuation',
        scope: '只读检查，不修改代码',
        projectId: 'proj-1',
      }, Date.now())
      const sessionId = `dsh-manager-owner-${ticket.id}`
      await ctx.dshManagerBoard.patchTicket(ticket.id, { ownerSessionId: sessionId })
      await ctx.dshManagerBoard.updateWorktreePlan(ticket.id, {
        mode: 'worktree',
        repoRoot: workspacePath,
        baseBranch: 'test',
        branch: 'feat-host-live',
        path: worktreeDir,
      })

      let sessionHeaderCwd = workspacePath
      const setCwdCalls: string[] = []
      const wd = ctx.get('workingDirectory' as never) as unknown as { set: (agent: unknown, path: string) => Promise<string> }
      const origSet = wd.set.bind(wd)
      wd.set = async (agent, path) => {
        setCwdCalls.push(path)
        sessionHeaderCwd = path
        return await origSet(agent, path)
      }
      const origSessionsGet = ctx.sessions.get.bind(ctx.sessions)
      ;(ctx.sessions as unknown as { get: (id: string) => unknown }).get = (id: string) => {
        if (id === sessionId) {
          return {
            id: sessionId,
            header: { cwd: sessionHeaderCwd },
            snapshotEvents: () => [{ type: 'turn/end', data: { reason: { kind: 'completed' } } }],
            append: () => {},
          }
        }
        return origSessionsGet(id as never)
      }
      const grantSpy = vi.spyOn(ctx.sandboxPolicy, 'registerWritableRoot')

      const registeredToolNames: string[] = []
      const hostAgent = {
        id: sessionId,
        ctx: {
          tools: {
            get: (name: string) => (registeredToolNames.includes(name) ? { name } : undefined),
            register: (tool: { name: string }) => {
              registeredToolNames.push(tool.name)
              return () => {}
            },
          },
        },
        followup: (msg: { content: { type: string; text?: string }[] }) => {
          followed.push({ sessionId, text: msg.content.map(c => c.text ?? '').join('') })
        },
        whenIdle: async () => {},
      }
      ;(ctx.agents as unknown as { get?: (id: string) => unknown }).get = (id: string) =>
        id === sessionId ? hostAgent : undefined
      ;(ctx.agents as unknown as { resume: () => Promise<never> }).resume = async () => {
        throw Object.assign(new Error(`session "${sessionId}" is already owned`), { name: 'SessionAlreadyOwnedError' })
      }
      ;(ctx.agents as unknown as { create: () => Promise<never> }).create = async () => {
        throw new Error('must not recreate already-owned session')
      }

      const result = await ctx.dshManagerOwner.continueTicket(ticket.id, '请继续完成检查')
      expect(result.phase).toBe('running')
      expect(followed.some(entry => entry.sessionId === sessionId && entry.text.includes('请继续完成检查'))).toBe(true)
      expect(registeredToolNames).toEqual(expect.arrayContaining(['ask_user', 'select_playbook', 'finish_ticket']))
      expect(setCwdCalls).toContain(realpathSync(worktreeDir))
      const grantsAfterFirst = grantSpy.mock.calls.length
      expect(grantsAfterFirst).toBeGreaterThanOrEqual(1)

      await ctx.dshManagerOwner.continueTicket(ticket.id, '第二次追问')
      expect(grantSpy.mock.calls.length).toBe(grantsAfterFirst)
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)
})
