/**
 * Read/write `<scratchDir>/owner-state.json` atomically.
 *
 * Write contract: temp file in the same directory, fsync-free rename, mode
 * 0600. Concurrent readers always observe either the previous or the next
 * complete file, never a partial one.
 */
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OWNER_STATE_FILE, type OwnerRecord, type OwnerStateFile } from './owner-types.ts'

function emptyState(): OwnerStateFile {
  return { version: 1, owners: [] }
}

function isOwnerRecord(value: unknown): value is OwnerRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<OwnerRecord>
  return typeof record.ticketId === 'string'
    && typeof record.sessionId === 'string'
    && typeof record.flowId === 'string'
    && typeof record.phase === 'string'
    && typeof record.startedAt === 'number'
    && typeof record.updatedAt === 'number'
    && typeof record.turnCount === 'number'
}

export async function readOwnerState(scratchDir: string): Promise<OwnerStateFile> {
  try {
    const raw = await readFile(join(scratchDir, OWNER_STATE_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<OwnerStateFile>
    const owners = Array.isArray(parsed.owners) ? parsed.owners.filter(isOwnerRecord) : []
    return { version: 1, owners }
  } catch {
    return emptyState()
  }
}

/**
 * Synchronous read for render paths that cannot await (board projections).
 * Same contract as {@link readOwnerState}: never throws, returns empty state.
 */
export function readOwnerStateSync(scratchDir: string): OwnerStateFile {
  try {
    const raw = readFileSync(join(scratchDir, OWNER_STATE_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<OwnerStateFile>
    const owners = Array.isArray(parsed.owners) ? parsed.owners.filter(isOwnerRecord) : []
    return { version: 1, owners }
  } catch {
    return emptyState()
  }
}

/** Replace the whole state file; callers serialize their own mutations per ticket. */
export async function writeOwnerState(scratchDir: string, state: OwnerStateFile): Promise<void> {
  await mkdir(scratchDir, { recursive: true })
  const target = join(scratchDir, OWNER_STATE_FILE)
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temp, target)
}

/** Upsert one owner record and return the persisted state. */
export async function putOwnerRecord(scratchDir: string, record: OwnerRecord): Promise<OwnerStateFile> {
  const current = await readOwnerState(scratchDir)
  const next: OwnerStateFile = {
    version: 1,
    owners: [
      ...current.owners.filter(item => item.ticketId !== record.ticketId),
      record,
    ],
  }
  await writeOwnerState(scratchDir, next)
  return next
}

export async function ownerRecordOf(scratchDir: string, ticketId: string): Promise<OwnerRecord | undefined> {
  const state = await readOwnerState(scratchDir)
  return state.owners.find(item => item.ticketId === ticketId)
}

/** Sync variant for render paths; see {@link readOwnerStateSync}. */
export function ownerRecordOfSync(scratchDir: string, ticketId: string): OwnerRecord | undefined {
  return readOwnerStateSync(scratchDir).owners.find(item => item.ticketId === ticketId)
}

/** Scratch dirs nest under a single task root; expose the path helper for callers. */
export function ownerStatePath(scratchDir: string): string {
  return join(scratchDir, OWNER_STATE_FILE)
}

