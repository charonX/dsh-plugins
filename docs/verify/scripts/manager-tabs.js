// docs/verify/scripts/manager-tabs.js — features/web-boot-and-sidebar.md 第 2 条
//
// 覆盖：中控台五个顶层标签页逐个可切换（看板 / 团队与流程 / 策略 / 运行监控 / 设置），
// 每次切换后该 tab 处于选中态、页面仍有内容、console 全程零报错。
// 由 run.sh 拼接 lib.js 后执行：./docs/verify/scripts/run.sh manager-tabs

const TABS = ["看板", "团队与流程", "策略", "运行监控", "设置"]
const MANAGER = "中控台"

const page = await openPage(VERIFY_URL)

const authWall = await page.evaluate(
  "/Connect to this Host|authentication required/.test(document.body.innerText || '')",
)
record(!authWall, "已通过鉴权", authWall ? "停在登录页，检查 VERIFY_URL 是否带 ?token=" : "ok")
if (authWall) finish("manager-tabs")

// ① 进入中控台
await page.evaluate(`(() => {
  const hit = [...document.querySelectorAll('button, a, [role="button"]')]
    .find((n) => (n.getAttribute('aria-label') || '').trim() === ${JSON.stringify(MANAGER)})
  if (hit) hit.click()
  return !!hit
})()`)
const tabbed = await waitFor(page, `document.querySelectorAll('[role="tab"]').length >= ${TABS.length}`)
record(tabbed, "中控台渲染出五个顶层标签页", tabbed ? `found tabs` : `未找到 ${TABS.length} 个 [role="tab"]`)

// ② 逐个切换：点完后该 tab 必须变为选中态，且页面仍有内容
for (const [i, tab] of TABS.entries()) {
  const clicked = await page.evaluate(`(() => {
    const hit = [...document.querySelectorAll('[role="tab"]')]
      .find((n) => (n.textContent || '').trim() === ${JSON.stringify(tab)})
    if (hit) hit.click()
    return !!hit
  })()`)
  if (!clicked) {
    record(false, `切换到「${tab}」`, "未找到该 [role=tab] 节点")
    continue
  }
  const selected = await waitFor(
    page,
    `[...document.querySelectorAll('[role="tab"]')].some((n) => (n.textContent || '').trim() === ${JSON.stringify(tab)} && n.getAttribute('aria-selected') === 'true')`,
    5000,
  )
  const hasBody = (await page.evaluate("(document.body.innerText || '').trim().length")).toString()
  record(selected, `切换到「${tab}」`, selected ? "aria-selected=true" : "点击后未进入选中态")
  record(Number(hasBody) > 200, `「${tab}」面板有内容`, `body ${hasBody} 字符`)
  await shot(page, `manager-tab-${i + 1}-${tab}`)
}

const errors = await drainErrors(page)
record(
  errors.length === 0,
  "console 零报错",
  errors.length === 0 ? "0 errors / 0 exceptions" : `${errors.length} 条，首条：${errors[0].slice(0, 200)}`,
)

finish("manager-tabs")
