import { isAbsolute, join, resolve, sep } from 'node:path'
import { formatLocalDate } from './fsWalk.js'
import { searchVault, type SearchResultItem } from './wikiSearch.js'

export interface AssembleBuckets {
  me_and_daily: SearchResultItem[]
  wiki: SearchResultItem[]
  raw_and_inbox: SearchResultItem[]
  other_outputs: SearchResultItem[]
}

export interface AssembleAssessment {
  verdict: string
  counts: {
    me_and_daily: number
    wiki: number
    raw_and_inbox: number
  }
  onDemandCompileCandidates: SearchResultItem[]
}

export interface AssembleTopicResult {
  topic: string
  assessment: AssembleAssessment
  buckets: AssembleBuckets
}

export function classifyBuckets(results: SearchResultItem[]): AssembleBuckets {
  const buckets: AssembleBuckets = {
    me_and_daily: [],
    wiki: [],
    raw_and_inbox: [],
    other_outputs: [],
  }
  for (const item of results) {
    if (item.layer === 'me' || item.layer === 'memory' || item.path.startsWith('30_Outputs/daily/')) {
      buckets.me_and_daily.push(item)
    } else if (item.layer === 'wiki') {
      buckets.wiki.push(item)
    } else if (item.layer === 'raw' || item.layer === 'inbox') {
      buckets.raw_and_inbox.push(item)
    } else {
      buckets.other_outputs.push(item)
    }
  }
  return buckets
}

export function assessReadiness(buckets: AssembleBuckets): AssembleAssessment {
  const meCount = buckets.me_and_daily.length
  const wikiCount = buckets.wiki.length
  const rawCount = buckets.raw_and_inbox.length

  let verdict: string
  if (meCount >= 3) {
    verdict = '料够写长篇（已有 >=3 条个人经历/观点/日更锚点，可由 personal-writing 串稿）'
  } else if (meCount >= 1) {
    verdict = '料够写短篇（400–800 字，或先追问补 1–2 个亲历场景）'
  } else {
    verdict = '缺个人材料（仅命中外部资料/概念，动笔前须先补充你自己的经历或反驳态度）'
  }

  const compileCandidates = buckets.raw_and_inbox
    .filter((item) => item.layer === 'raw' && item.score >= 6.0)
    .slice(0, 3)

  return {
    verdict,
    counts: {
      me_and_daily: meCount,
      wiki: wikiCount,
      raw_and_inbox: rawCount,
    },
    onDemandCompileCandidates: compileCandidates,
  }
}

export function assembleTopic(vaultRootInput: string, topic: string, limit = 24): AssembleTopicResult {
  const vaultRoot = resolve(vaultRootInput)
  const searchRes = searchVault(vaultRoot, topic, 'all', limit)
  const buckets = classifyBuckets(searchRes.results)
  const assessment = assessReadiness(buckets)
  return {
    topic,
    assessment,
    buckets,
  }
}

export function renderAssembleMarkdown(
  topic: string,
  buckets: AssembleBuckets,
  assessment: AssembleAssessment,
): string {
  const today = formatLocalDate()
  const counts = assessment.counts
  const lines: string[] = [
    `# 选题抓料装配单：${topic}`,
    '',
    `> 生成日期：${today} | 命中：个人素材 ${counts.me_and_daily} 条 / Wiki 概念 ${counts.wiki} 条 / 外部原文 ${counts.raw_and_inbox} 条`,
    '',
    '## 1. 素材充足度判断',
    '',
    `- **结论**：${assessment.verdict}`,
    '',
    '## 2. 你的亲历、观点与日更（决定文章能不能立住）',
    '',
  ]

  if (buckets.me_and_daily.length === 0) {
    lines.push('- （暂未命中 `25_Me/`、`memory/daily/` 或 `30_Outputs/daily/`；动笔前建议先补充你的真实经历或反对意见）')
  } else {
    for (const item of buckets.me_and_daily.slice(0, 8)) {
      const snip = item.snippet ? ` — ${item.snippet}` : ''
      lines.push(`- \`${item.path}\`（score=${item.score}）**${item.title}**${snip}`)
    }
  }

  lines.push('', '## 3. 已有 Wiki 概念与图谱联想（`20_Wiki/`）', '')
  if (buckets.wiki.length === 0) {
    lines.push('- （暂未命中已编译概念页）')
  } else {
    for (const item of buckets.wiki.slice(0, 8)) {
      const tag = item.matchMode === 'graph' ? ' [图谱联想]' : ''
      const desc = item.description ? `：${item.description}` : ''
      lines.push(`- \`[[${item.stem}]]\`${tag}（\`${item.path}\`, score=${item.score}）${desc}`)
    }
  }

  lines.push('', '## 4. 外部原文与事实依据（`10_Raw/` + `00_Inbox/`）', '')
  if (buckets.raw_and_inbox.length === 0) {
    lines.push('- （暂未命中外部原始资料）')
  } else {
    for (const item of buckets.raw_and_inbox.slice(0, 8)) {
      const snip = item.snippet ? ` — ${item.snippet}` : ''
      lines.push(`- \`${item.path}\`（score=${item.score}）**${item.title}**${snip}`)
    }
  }

  lines.push('', '## 5. 按需编译建议（以输出拉动 Wiki，不强求全量编译）', '')
  const candidates = assessment.onDemandCompileCandidates
  if (candidates.length === 0) {
    lines.push('- 当前无需额外编译外部原文。')
  } else {
    lines.push('以下 `10_Raw/` 原文在本次选题中高频/高分命中；如果写稿时确实要反复引用其中概念，可顺手用 `knowledge-compile` 提炼进 `20_Wiki/`：')
    for (const c of candidates) {
      lines.push(`- \`${c.path}\`（score=${c.score}）`)
    }
  }

  lines.push('', '## 6. 下一步建议', '')
  if (counts.me_and_daily === 0) {
    lines.push('- 先回答 1–2 个具体问题补出真实经历或态度，再交给 `personal-writing` 串稿。')
  } else {
    lines.push('- 可直接带着以上素材路径调用 `personal-writing` 过素材闸门并串出初稿。')
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function resolveSafeAssembleOutPath(vaultRootInput: string, outArg: string): string {
  const vaultRoot = resolve(vaultRootInput)
  const outPath = isAbsolute(outArg) ? resolve(outArg) : resolve(join(vaultRoot, outArg))
  const draftsDir = resolve(join(vaultRoot, '30_Outputs', 'drafts'))
  if (outPath === draftsDir || outPath.startsWith(`${draftsDir}${sep}`)) {
    throw new Error('装配单是过程产物，不要写入 30_Outputs/drafts；请改写到 home-repos/scratch/tasks/，或省略 --out 直接输出到 stdout')
  }
  return outPath
}
