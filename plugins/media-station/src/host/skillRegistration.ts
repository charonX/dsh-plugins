import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import type { DbsSkillLoader } from './skills.js'

export function stripSkillFrontmatter(raw: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(raw)
  return (match ? raw.slice(match[0].length) : raw).trim()
}

export function registerDbsSkills(ctx: Context, loader: DbsSkillLoader): void {
  for (const info of loader.listSkills()) {
    if (!info.available) continue
    let raw: string
    try {
      raw = readFileSync(info.path, 'utf8')
    } catch {
      continue
    }
    ctx.effect(() => ctx.skills.register({
      name: info.id,
      description: info.description,
      source: 'runtime',
      provider: 'media-station',
      path: info.path,
      resourceBase: { kind: 'directory', path: dirname(info.path) },
      content: stripSkillFrontmatter(raw),
      invocation: { modelInvocable: false, userInvocable: true },
    }), `media-station: skill ${info.id}`)
  }
}
