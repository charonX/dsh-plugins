import z from '@deepseek-ai/schemastery'
import type Schema from '@deepseek-ai/schemastery'

export interface Config {
  /** Managed library root; defaults to `<dshHome>/skills-manager/library`. */
  libraryDir?: string
  /** Manager state file; defaults to `<dshHome>/skills-manager/manager-state.json`. */
  statePath?: string
  /** Per-project link record; defaults to `<dshHome>/skills-manager/links.json`. */
  linksPath?: string
  /** Last update-check record; defaults to `<dshHome>/skills-manager/updates.json`. */
  updatesPath?: string
  /** Import provenance record; defaults to `<dshHome>/skills-manager/imports.json`. */
  importsPath?: string
  providerName?: string
  /** Provider precedence rank; lower wins against other providers. */
  rank?: number
  routePrefix?: string
  allowFileProtocol?: boolean
  scanSkillDirs?: string[]
}

export const Config: Schema<Config> = z.object({
  libraryDir: z.string(),
  statePath: z.string(),
  linksPath: z.string(),
  updatesPath: z.string(),
  importsPath: z.string(),
  providerName: z.string().min(1).default('skills-manager'),
  rank: z.number().default(450),
  routePrefix: z.string().default('/dsh-skills-manager'),
  allowFileProtocol: z.boolean().default(true),
  scanSkillDirs: z.array(z.string()).default([]),
})
