import { spawnSync } from 'node:child_process'

export interface GlabDetection {
  readonly installed: boolean
  readonly version?: string
}

export type CommandProbe = (command: string, args: readonly string[]) => { status: number | null; error?: unknown; stdout?: string } | undefined

export const defaultCommandProbe: CommandProbe = (command, args) => {
  const result = spawnSync(command, [...args], { windowsHide: true, timeout: 10_000, encoding: 'utf8' })
  return { status: result.status, error: result.error, stdout: result.stdout }
}

export function detectGlab(probe: CommandProbe = defaultCommandProbe): GlabDetection {
  const result = probe('glab', ['--version'])
  if (result === undefined || result.error !== undefined || result.status !== 0) {
    return { installed: false }
  }
  const version = result.stdout?.trim()
  return version === undefined ? { installed: true } : { installed: true, version }
}

export function glabInstallCommand(platform: string = process.platform): string {
  if (platform === 'darwin') return 'brew install glab'
  if (platform === 'linux') return 'brew install glab  # or see https://gitlab.com/gitlab-org/cli#installation for your distro'
  return 'winget install GLab.Glab'
}
