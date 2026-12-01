// docs/verify/scripts/web-boot.js — features/web-boot-and-sidebar.md 第 1 条
//
// 覆盖：`dsh web` 启动后页面能渲染、已关联的自建插件在侧栏出现、全程 console 零报错。
// 判定全部是字面量（见 skills/evidence/SKILL.md §5），不依赖人读。
// 由 run.sh 拼接 lib.js 后执行：./docs/verify/scripts/run.sh web-boot
//
// 前置：目标 profile 已关联自建插件（`./dev.sh -a -p web --link-missing --no-start`）。
// 侧栏入口用的是本地化显示名，改文案或换语言时同步改 PLUGIN_LABELS。

const PLUGIN_LABELS = ["中控台", "系统监控"]

const page = await openPage(VERIFY_URL)

const body = () => page.evaluate("(document.body.innerText || '')")

// ① 鉴权墙：没带 token 或 token 失效时这里是「Connect to this Host」，别把它当页面本身
const authWall = await page.evaluate(
  "/Connect to this Host|authentication required/.test(document.body.innerText || '')",
)
record(!authWall, "已通过鉴权", authWall ? "停在登录页，检查 VERIFY_URL 是否带 ?token=" : "ok")
if (authWall) finish("web-boot")

// ② 渲染完成：body 有实质文本（不是空白骨架）
const rendered = await waitFor(
  page,
  "document.readyState === 'complete' && (document.body.innerText || '').trim().length > 200",
)
record(rendered, "页面渲染完成", rendered ? "body 文本 > 200 字符" : "15s 内 body 文本仍为空/过短")

expectContains(await page.url(), ":3080", "URL 命中本次实例")

const title = await page.title()
record(Boolean(title && title.trim()), "页面标题非空", JSON.stringify(title))

await shot(page, "web-boot-01-loaded")

// ③ 侧栏出现自建插件入口（按显示名匹配，不猜 class）
const text = await body()
const found = PLUGIN_LABELS.filter((label) => text.includes(label))
record(
  found.length === PLUGIN_LABELS.length,
  "侧栏出现自建插件入口",
  `命中 ${found.length}/${PLUGIN_LABELS.length}：${PLUGIN_LABELS.map((l) => `${l}${found.includes(l) ? "✓" : "✗"}`).join(" ")}`,
)

// ④ 点进中控台，确认不是死链（点完页面仍有内容）
if (found.includes("中控台")) {
  await page.evaluate(`(() => {
    const hit = [...document.querySelectorAll('button, a, [role="button"]')]
      .find((n) => (n.getAttribute('aria-label') || '').trim() === '中控台')
    if (hit) hit.click()
    return !!hit
  })()`)
  const opened = await waitFor(page, "(document.body.innerText || '').trim().length > 200")
  record(opened, "点击中控台后页面仍有内容", opened ? "ok" : "点击后 body 为空")
  await shot(page, "web-boot-02-manager")
}

// ⑤ 全程 console / 未捕获异常为零
const errors = await drainErrors(page)
record(
  errors.length === 0,
  "console 零报错",
  errors.length === 0 ? "0 errors / 0 exceptions" : `${errors.length} 条，首条：${errors[0].slice(0, 200)}`,
)

finish("web-boot")
