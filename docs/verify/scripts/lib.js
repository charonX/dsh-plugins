// docs/verify/scripts/lib.js — 验证脚本共享助手
//
// 本文件不单独运行：run.sh 会把它与 <feature>.js 拼接后整体送入 `ego-browser nodejs`。
// 因此遵守三条硬约束：
//   1. 只用顶层 const / function 声明，不使用 import / export（拼接后是同一个模块作用域）；
//   2. 所有路径用 __VERIFY_ROOT__ / __VERIFY_OUT__ 占位符，由 run.sh 替换成绝对路径
//      （ego 的 cwd 是 /，且不继承 shell 环境变量，脚本内拿不到相对路径）；
//   3. 下面定义的名字，feature 脚本里不要再声明一次。
//
// 判定纪律见 skills/evidence/SKILL.md §5：脚本必须自己下结论，打印 PASS/FAIL 并设退出码。

const VERIFY_ROOT = "__VERIFY_ROOT__"
const VERIFY_OUT = "__VERIFY_OUT__"
const VERIFY_URL = "__VERIFY_URL__"

const __checks = []

function record(ok, label, detail) {
  __checks.push({ ok: Boolean(ok), label, detail: String(detail ?? "") })
}

function expectContains(haystack, needle, label) {
  const text = String(haystack ?? "")
  record(text.includes(needle), label, text.includes(needle) ? `含 "${needle}"` : `未含 "${needle}"`)
}

function expectEqual(actual, expected, label) {
  const ok = String(actual ?? "") === String(expected ?? "")
  record(ok, label, ok ? `= ${expected}` : `实际 ${actual}，期望 ${expected}`)
}

// 打开页面并接上 console：ego 默认向页面隐藏 console，必须先 disable 再 enable，
// 否则「console 零报错」是假绿。
async function openPage(url) {
  const task = await taskSpace(`verify ${url}`)
  const page = task.page("p1")
  await page.cdp("egoAutomated.disable")
  await page.cdp("Runtime.enable")
  await page.goto(url)
  return page
}

// 读取并清空本页累积的 CDP 事件，返回错误摘要（console.error + 未捕获异常）。
async function drainErrors(page) {
  const events = await page.events()
  const out = []
  for (const ev of events ?? []) {
    if (ev?.method === "Runtime.consoleAPICalled" && ev?.params?.type === "error") {
      const args = ev.params.args ?? []
      out.push(`console.error: ${args.map((a) => a?.value ?? a?.description ?? "?").join(" ")}`)
    }
    if (ev?.method === "Runtime.exceptionThrown") {
      const d = ev.params?.exceptionDetails ?? {}
      out.push(`exception: ${d.exception?.description ?? d.text ?? "unknown"}`)
    }
  }
  return out
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 轮询等待页内表达式为真；超时返回 false（由调用方记成 FAIL，不抛异常中断）。
async function waitFor(page, expression, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ok = await page.evaluate(`(() => { try { return Boolean(${expression}) } catch (e) { return false } })()`)
    if (ok) return true
    await sleep(250)
  }
  return false
}

async function shot(page, name) {
  const path = `${VERIFY_OUT}/${name}.png`
  await page.screenshot({ path })
  return path
}

// 收口：没有检查项也算失败——空证据不是证据。
function finish(title) {
  // 首行必须是本轮标识：evidence §7 条件 6 靠它判"是不是旧产物"
  console.log(`commit=__VERIFY_COMMIT__`)
  for (const c of __checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"} ${title}: ${c.label} :: ${c.detail}`)
  }
  const failed = __checks.filter((c) => !c.ok)
  const ok = __checks.length > 0 && failed.length === 0
  console.log(
    ok
      ? `PASS ${title} ${__checks.length} checks`
      : `FAIL ${title} ${failed.length}/${__checks.length} checks failed`,
  )
  process.exit(ok ? 0 : 1)
}
