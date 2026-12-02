/**
 * Real-git tests for `ensureTicketWorktree` remote base alignment (AC-4):
 * - Fetches `origin/<baseBranch>` and cuts the worktree branch from `origin/<baseBranch>`
 *   even when local `<baseBranch>` is behind the remote.
 * - Gracefully falls back to local `<baseBranch>` without throwing when offline / remote unavailable.
 */
import { execFileSync } from 'node:child_process'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { afterAll, describe, expect, test } from 'vitest'
import { ensureTicketWorktree } from '../../src/dispatch/worktree.ts'

const tempDirs: string[] = []

function createNodeSubprocess(): SubprocessRuntime {
  return {
    resolveExecutable: async (command: string) => command,
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0]!, spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const outChunks: Buffer[] = []
      const errChunks: Buffer[] = []
      child.stdout?.on('data', c => outChunks.push(c as Buffer))
      child.stderr?.on('data', c => errChunks.push(c as Buffer))
      const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
      })
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        collected: {
          stdout: { readFrom: (offset: number) => ({ text: Buffer.concat(outChunks).toString('utf8').slice(offset), nextOffset: offset + outChunks.length, lossy: false }) },
          stderr: { readFrom: (offset: number) => ({ text: Buffer.concat(errChunks).toString('utf8').slice(offset), nextOffset: offset + errChunks.length, lossy: false }) },
        },
        done,
        terminate: () => child.kill(),
        waitForExit: async () => { await done.catch(() => {}); return true },
      }
    },
  } as unknown as SubprocessRuntime
}

function gitSync(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    encoding: 'utf8',
  }).trim()
}

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('ensureTicketWorktree remote base alignment', () => {
  test('fetches origin/main and cuts the worktree branch from origin/main when local main is behind', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wt-remote-'))
    tempDirs.push(root)
    const bareDir = join(root, 'origin.git')
    const seedDir = join(root, 'seed')
    const localDir = join(root, 'local')
    await mkdir(bareDir, { recursive: true })
    await mkdir(seedDir, { recursive: true })

    gitSync(bareDir, 'init', '--bare', '--initial-branch=main')
    gitSync(seedDir, 'init', '--initial-branch=main')
    gitSync(seedDir, 'config', 'user.email', 'test@example.com')
    gitSync(seedDir, 'config', 'user.name', 'Test')
    await writeFile(join(seedDir, 'README.md'), 'v1\n', 'utf8')
    gitSync(seedDir, 'add', 'README.md')
    gitSync(seedDir, 'commit', '-m', 'init v1')
    gitSync(seedDir, 'remote', 'add', 'origin', bareDir)
    gitSync(seedDir, 'push', '-u', 'origin', 'main')

    // Local checkout is at v1 and never pulls again.
    gitSync(root, 'clone', bareDir, localDir)
    gitSync(localDir, 'config', 'user.email', 'test@example.com')
    gitSync(localDir, 'config', 'user.name', 'Test')
    const localMainSha = gitSync(localDir, 'rev-parse', 'main')

    // Another contributor pushes v2 directly to origin/main.
    await writeFile(join(seedDir, 'remote-only.txt'), 'from origin/main v2\n', 'utf8')
    gitSync(seedDir, 'add', 'remote-only.txt')
    gitSync(seedDir, 'commit', '-m', 'remote v2')
    gitSync(seedDir, 'push', 'origin', 'main')
    const remoteMainSha = gitSync(seedDir, 'rev-parse', 'main')
    expect(remoteMainSha).not.toBe(localMainSha)

    const subprocess = createNodeSubprocess()
    const wt = await ensureTicketWorktree(subprocess, localDir, 'ticket-remote-1', {
      branch: 'feat-test-remote-base',
      baseBranch: 'main',
    })
    const wtHead = gitSync(wt, 'rev-parse', 'HEAD')
    expect(wtHead).toBe(remoteMainSha)
  })

  test('falls back cleanly to local baseBranch with a warning when origin fetch fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wt-offline-'))
    tempDirs.push(root)
    const localDir = join(root, 'local')
    await mkdir(localDir, { recursive: true })
    gitSync(localDir, 'init', '--initial-branch=main')
    gitSync(localDir, 'config', 'user.email', 'test@example.com')
    gitSync(localDir, 'config', 'user.name', 'Test')
    await writeFile(join(localDir, 'README.md'), 'local\n', 'utf8')
    gitSync(localDir, 'add', 'README.md')
    gitSync(localDir, 'commit', '-m', 'local init')
    gitSync(localDir, 'remote', 'add', 'origin', join(root, 'missing-remote.git'))
    const localMainSha = gitSync(localDir, 'rev-parse', 'main')

    const warnings: string[] = []
    const subprocess = createNodeSubprocess()
    const wt = await ensureTicketWorktree(subprocess, localDir, 'ticket-offline-1', {
      branch: 'feat-test-offline',
      baseBranch: 'main',
      onWarn: msg => warnings.push(msg),
    })
    expect(gitSync(wt, 'rev-parse', 'HEAD')).toBe(localMainSha)
    expect(warnings.length).toBeGreaterThan(0)
  })

  test('falls back cleanly when git fetch subprocess promise rejects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wt-throw-'))
    tempDirs.push(root)
    const localDir = join(root, 'local')
    await mkdir(localDir, { recursive: true })
    gitSync(localDir, 'init', '--initial-branch=main')
    gitSync(localDir, 'config', 'user.email', 'test@example.com')
    gitSync(localDir, 'config', 'user.name', 'Test')
    await writeFile(join(localDir, 'README.md'), 'local\n', 'utf8')
    gitSync(localDir, 'add', 'README.md')
    gitSync(localDir, 'commit', '-m', 'local init')
    gitSync(localDir, 'remote', 'add', 'origin', 'https://example.invalid/repo.git')
    const localMainSha = gitSync(localDir, 'rev-parse', 'main')

    const baseSubprocess = createNodeSubprocess()
    const throwingSubprocess = {
      ...baseSubprocess,
      spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
        if (spec.argv.includes('fetch')) {
          return {
            stdin: undefined,
            stdout: undefined,
            stderr: undefined,
            control: undefined,
            collected: {
              stdout: { readFrom: (offset: number) => ({ text: '', nextOffset: offset, lossy: false }) },
              stderr: { readFrom: (offset: number) => ({ text: '', nextOffset: offset, lossy: false }) },
            },
            done: Promise.reject(new Error('ETIMEDOUT fetch timed out')),
            terminate: () => {},
            waitForExit: async () => false,
          } as unknown as SubprocessHandle
        }
        return baseSubprocess.spawn(spec)
      },
    } as unknown as SubprocessRuntime

    const warnings: string[] = []
    const wt = await ensureTicketWorktree(throwingSubprocess, localDir, 'ticket-throw-1', {
      branch: 'feat-test-throw',
      baseBranch: 'main',
      onWarn: msg => warnings.push(msg),
    })
    expect(gitSync(wt, 'rev-parse', 'HEAD')).toBe(localMainSha)
    expect(warnings.some(msg => msg.includes('ETIMEDOUT'))).toBe(true)
  })
})
