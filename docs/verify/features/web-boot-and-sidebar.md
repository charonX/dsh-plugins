# Web 启动与侧栏面板渲染

## Sub-features

- `dsh web` 启动后页面正常加载、无未捕获控制台/运行时异常
- 侧边栏展示已关联的自建插件图标（`dsh-manager`、`skills-manager`、`model-studio`、`system-dashboard`、`immersive-translate`）并支持点击进入与切回会话
- 深色/浅色主题切换时，自建插件遵循 `--dsw-alias-*` token 且无不可读文字或遮挡

## How to get to it (user POV)

启动 `dsh web` 后在浏览器打开服务地址（默认 `http://127.0.0.1:3080/`，需有效会话或本地访问权限），依次点击左侧栏图标并在顶部或设置中切换主题。

## Driving it

1. **实例在跑.** 运行 `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3080/`。输出 `200`；不是 200 先按 [../README.md](../README.md) §3 Launch 起来，不要对着旧实例验。
2. **加载 + 侧栏入口 + 控制台干净.** 运行 `./docs/verify/scripts/run.sh web-boot`。输出含 `PASS web-boot` 且无 `FAIL` 行；截图 `web-boot-01-loaded.png` / `web-boot-02-manager.png` 落在证据目录。
3. **五个顶层标签页.** 运行 `./docs/verify/scripts/run.sh manager-tabs`。输出含 `PASS manager-tabs`；截图 `manager-tab-<n>-<标签名>.png` 落在证据目录。
4. **主题切换.** 运行 `./docs/verify/scripts/run.sh theme-switch`。输出含 `PASS theme-switch`（脚本待补，见下）。
5. 其余自建插件（系统监控 / 模型工坊 / 技能管理 / 沉浸式翻译）各一条脚本，缺脚本的按第一次散文驱动并当场补。

**待补脚本**：`scripts/theme-switch.js`（深浅色切换后自建插件仍遵循 `--dsw-alias-*` token，无不可读文字或遮挡）。首次散文驱动后 24h 内补齐，否则本 feature 的第二轮验证判阻塞。

## Gotchas

- 实测插件 UI 变更前需确认对应 `exports['./client']`（如 `lib/client.js` 或 `client/client.js`）为最新构建产物；若刚执行过构建且页面已打开，`dsh-client-hmr` 约 0.5s 热替换，必要时硬刷新确认。
- 截取或保存 URL/页面信息时不得包含鉴权 `token` 参数。
- `ego-browser` 默认向页面隐藏 console：脚本必须先 `page.cdp("egoAutomated.disable")` 再 `page.cdp("Runtime.enable")`（`scripts/lib.js` 的 `openPage()` 已封装），否则「console 零报错」是假绿。
- `ego-browser nodejs` 的 cwd 是 `/` 且不继承 shell 环境变量，脚本里只能用 `__VERIFY_ROOT__` / `__VERIFY_OUT__` / `__VERIFY_URL__` 占位符（由 `run.sh` 替换），不要写相对路径或 `process.env`。
