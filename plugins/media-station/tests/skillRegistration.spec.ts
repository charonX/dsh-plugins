import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import { registerDbsSkills, stripSkillFrontmatter } from '../src/host/skillRegistration.js'
import { DbsSkillLoader } from '../src/host/skills.js'

const SKILL_IDS = [
  'dbs-content',
  'dbs-resonate',
  'dbs-plain-writing',
  'dbs-speak-human',
  'dbs-ai-check',
  'dbs-content-risk-check',
  'dbs-title-cover-intro',
  'dbs-wechat-html',
] as const

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('dbs skill registration', () => {
  it('strips frontmatter and registers user-invocable skills', () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-skill-reg-'))
    tempDirs.push(dir)
    for (const id of SKILL_IDS) {
      mkdirSync(join(dir, id), { recursive: true })
      writeFileSync(join(dir, id, 'SKILL.md'), `---\nname: ${id}\ndescription: test\n---\n# ${id}\n正文`, 'utf8')
    }
    const loader = new DbsSkillLoader(() => dir)
    const registrations: SkillRegistration[] = []
    const fakeCtx = {
      skills: {
        register: (skill: SkillRegistration) => {
          registrations.push(skill)
          return () => {}
        },
      },
      effect: (fn: () => () => void) => {
        fn()
        return () => {}
      },
    } as unknown as Context
    registerDbsSkills(fakeCtx, loader)

    expect(registrations).toHaveLength(SKILL_IDS.length)
    for (const registration of registrations) {
      expect(registration.invocation).toEqual({ modelInvocable: false, userInvocable: true })
      expect(registration.content).not.toContain('description: test')
      expect(registration.content).toContain('# dbs-')
      expect(registration.resourceBase).toEqual({ kind: 'directory', path: join(dir, registration.name) })
    }
    expect(stripSkillFrontmatter('---\nname: x\n---\n\n# X')).toBe('# X')
  })
})
