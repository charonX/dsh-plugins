import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DbsSkillInfo, DbsSkillStage } from '../shared/api.js'

interface SkillPreset {
  readonly id: string
  readonly title: string
  readonly stage: DbsSkillStage
  readonly description: string
}

const DBS_WRITING_PRESETS: readonly SkillPreset[] = [
  {
    id: 'dbs-content',
    title: '内容结构诊断',
    stage: 'polish',
    description: '诊断内容组织、论证效率与认知落差',
  },
  {
    id: 'dbs-resonate',
    title: '共鸣断点诊断',
    stage: 'polish',
    description: '找出稿件未打中目标受众的断点与删改建议',
  },
  {
    id: 'dbs-plain-writing',
    title: '平铺直叙去包装',
    stage: 'polish',
    description: '去掉营销腔、痛点渲染与抽象拔高，按事实顺序表达',
  },
  {
    id: 'dbs-speak-human',
    title: '说人话口语化',
    stage: 'polish',
    description: '去掉书面腔与客服腔，改成真人自然表达',
  },
  {
    id: 'dbs-ai-check',
    title: 'AI 味检测',
    stage: 'check',
    description: '扫描 22 项 AI 写作指纹，按原句定位标出问题',
  },
  {
    id: 'dbs-content-risk-check',
    title: '发布风险排雷',
    stage: 'check',
    description: '逐句检查敏感词、平台机器审核风险与最小改法',
  },
  {
    id: 'dbs-title-cover-intro',
    title: '标题封面开头',
    stage: 'package',
    description: '面向公众号、小红书、图文号生成标题、封面字与开头',
  },
  {
    id: 'dbs-wechat-html',
    title: '公众号排版',
    stage: 'package',
    description: '按 dbs-wechat-html 规则生成微信粘贴安全的行内样式 HTML',
  },
]

export class DbsSkillLoader {
  private readonly getSkillsDir: () => string

  constructor(getSkillsDir: () => string) {
    this.getSkillsDir = getSkillsDir
  }

  listSkills(): DbsSkillInfo[] {
    const root = resolve(this.getSkillsDir())
    return DBS_WRITING_PRESETS.map((preset) => {
      const skillPath = join(root, preset.id, 'SKILL.md')
      return {
        id: preset.id,
        title: preset.title,
        stage: preset.stage,
        description: preset.description,
        available: existsSync(skillPath),
        path: skillPath,
      }
    })
  }

  readSkillBody(skillId: string): { info: DbsSkillInfo; body: string } | null {
    const preset = DBS_WRITING_PRESETS.find((item) => item.id === skillId)
    if (!preset) return null
    const skillPath = join(resolve(this.getSkillsDir()), preset.id, 'SKILL.md')
    const available = existsSync(skillPath)
    const info: DbsSkillInfo = {
      id: preset.id,
      title: preset.title,
      stage: preset.stage,
      description: preset.description,
      available,
      path: skillPath,
    }
    if (!available) {
      return {
        info,
        body: `${preset.title}：${preset.description}`,
      }
    }
    return {
      info,
      body: readFileSync(skillPath, 'utf8'),
    }
  }
}
