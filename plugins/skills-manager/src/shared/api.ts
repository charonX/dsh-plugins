export interface SkillInvocationPolicy {
  readonly modelInvocable: boolean
  readonly userInvocable: boolean
}

export interface UpdateCheck {
  readonly checkedAt: string
  readonly localCommit?: string
  readonly remoteCommit?: string
  readonly behind?: number
  readonly ahead?: number
  readonly dirty?: boolean
  readonly remoteVersion?: string
  readonly error?: { readonly code: string; readonly message: string }
}

export interface SkillView {
  /** Directory name; stable identity inside its source. */
  readonly skillName: string
  /** Catalog name from frontmatter; absent when the file is invalid. */
  readonly name?: string
  readonly description?: string
  readonly whenToUse?: string
  readonly invocation: SkillInvocationPolicy
  readonly relativePath: string
  readonly valid: boolean
  /** Why the file is invalid; present only when `valid` is false. */
  readonly problem?: string
  readonly enabled: boolean
  readonly note?: string
}

export interface SourceView {
  readonly slug: string
  readonly sourceType: 'git' | 'local'
  readonly sourceUrl?: string
  readonly version?: string
  readonly enabled: boolean
  readonly category?: string
  readonly note?: string
  readonly problem?: string
  readonly update?: UpdateCheck
  readonly skills: readonly SkillView[]
}

export interface LibrarySnapshot {
  readonly libraryDir: string
  readonly statePath: string
  readonly sources: readonly SourceView[]
}

export type JobStatus = 'pending' | 'running' | 'success' | 'error'

export interface JobError {
  readonly code: string
  readonly message: string
}

export interface JobView {
  readonly id: string
  readonly status: JobStatus
  /** Terminal error; null unless status is `error`. */
  readonly error: JobError | null
  /** Accumulated command output; null until the command emits something. */
  readonly log: string | null
}

export interface ApiErrorBody {
  readonly error: { readonly code: string; readonly message: string }
}

export interface JobAcceptedBody {
  readonly jobId: string
}

export interface InstallRequestBody {
  readonly sourceType: 'git' | 'local'
  readonly identifier: string
  /** Replace an existing local source with the same slug. */
  readonly force?: boolean
}

export interface SourcePatch {
  readonly enabled?: boolean
  readonly category?: string
  readonly note?: string
}

export interface SkillPatch {
  readonly enabled?: boolean
  readonly note?: string
}

export interface ScanRootView {
  /** Stable key, also used for the imported source slug. */
  readonly key: string
  readonly label: string
  readonly path: string
  readonly exists: boolean
}

export interface ScanExistingView {
  readonly source: string
  readonly skillName: string
  readonly hash: string
}

export interface ScanSkillView {
  readonly path: string
  /** Catalog name from frontmatter, or the file/directory name when invalid. */
  readonly name: string
  readonly dirName: string
  readonly description?: string
  readonly hash: string
  readonly problem?: string
  readonly originKey: string
  readonly originLabel: string
  readonly originPath: string
  readonly status: 'importable' | 'imported' | 'conflict' | 'invalid'
  readonly existing?: ScanExistingView
}

export interface ScanResponse {
  /** Roots the scanner looked at, including missing ones. */
  readonly roots: readonly ScanRootView[]
  readonly skills: readonly ScanSkillView[]
}

export interface ImportRequest {
  readonly paths: readonly string[]
  /** Replace a conflicting copy that this manager imported earlier. */
  readonly overwrite?: boolean
}

export interface ImportOutcome {
  readonly path: string
  readonly name: string
  readonly status: 'imported' | 'overwritten' | 'skipped' | 'conflict' | 'failed'
  readonly source?: string
  readonly skillName?: string
  readonly code?: string
  readonly message?: string
}

export interface ImportResponse {
  readonly outcomes: readonly ImportOutcome[]
}

export interface WorkspaceOptionView {
  readonly path: string
  readonly title: string
}

export interface AgentTargetView {
  /** Stable registry key used in link requests and records. */
  readonly name: string
  readonly displayName: string
  readonly skillsDir: string
  readonly universal: boolean
}

export interface LinkEntryView {
  readonly source: string
  readonly skillName: string
  /** Whether this project distributes the skill; false keeps the record but removes its links. */
  readonly enabled: boolean
}

export interface LinkTargetView {
  readonly agents: readonly string[]
  readonly skillsDir: string
  readonly skillName: string
  readonly source?: string
  readonly state: 'linked' | 'missing' | 'broken' | 'conflict' | 'external'
  readonly path: string
  /** Resolved target for a healthy link, or the intended target for a missing one. */
  readonly target?: string
  /** Why the position is not usable, for `broken`, `conflict`, and `external`. */
  readonly problem?: string
}

export interface ProjectLinkView {
  readonly project: string
  readonly exists: boolean
  readonly agents: readonly string[]
  readonly entries: readonly LinkEntryView[]
  readonly targets: readonly LinkTargetView[]
  /** Entries recorded for the project whose skill is no longer in the library. */
  readonly stale: readonly LinkEntryView[]
}

export interface LinkReport {
  readonly project: ProjectLinkView
  readonly counts: Readonly<Record<'linked' | 'missing' | 'broken' | 'conflict' | 'external', number>>
}

export interface LinkRequestBody {
  readonly project: string
  readonly source: string
  /** One skill of the source; omitted links every enabled skill of the source. */
  readonly skillName?: string
  /** Agent keys to target; omitted uses the project's recorded agents or `dsh`. */
  readonly agents?: readonly string[]
  /** Per-project distribution switch; required by `PUT /api/links`. */
  readonly enabled?: boolean
}

export const DEFAULT_ROUTE_PREFIX = '/dsh-skills-manager'

export const LOCALE_NAMESPACE = 'skills-manager'
