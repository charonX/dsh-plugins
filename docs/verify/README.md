# DSH 验证手册（`repos/dsh`）

本手册供通用 `/verify` Skill 在 `repos/dsh` 工作区内执行实证验证时读取。所有操作遵守 [repos/dsh/AGENTS.md](../../AGENTS.md) 的安全边界：**严禁在输出、日志或证据文件中打印任何 `.env`、会话 token、密码或凭据。**

## 1. Surface（验证表面）

- **主表面**：`dsh web`（Cordis Host + Web UI + 插件 HTTP API + Cordis Remote RPC，默认端口 `3080`）。
- **门禁表面**：`deepseek-harness` 构建产物一致性 + `./check-plugins-against-harness.sh` + 插件 `vitest` 单元测试。

## 2. Doctor（只读前置体检）

在驱动 UI 或接口前，先运行只读体检脚本：

```sh
./docs/verify/scripts/doctor.sh
```

脚本检查四项前置条件（任一失败或产品过期均应先修复再测）：
1. `deepseek-harness` 关键产物存在且不比 `src/**/*.ts` 旧；
2. 工作区插件（`dsh-manager`、`external-agents`、`skills-manager` 等）的 `lib/` 与各自 `exports['./client']` 产物不比 `src/` 旧；
3. `~/.dsh/profiles/web/package.json` 的 `link:` 路径均指向当前 `repos/dsh` 下的对应插件目录；
4. 本机 `127.0.0.1:3080`（可通过 `DSH_VERIFY_PORT` 覆盖）服务存活状态及核心只读路由可达性。

再跑宿主类型与构建对齐门禁（不可用单仓 `pnpm typecheck` 替代）：

```sh
./check-plugins-against-harness.sh --skip-build
```

## 3. Launch（启动与隔离约定）

- **构建并启动（或热重载已运行实例）**：
  ```sh
  ./dev.sh -a -p web --port 3080
  ```
  - 若 `127.0.0.1:3080` 已在运行，仅重新构建改动插件并用 `./dev.sh --reload-only` 触发 Host 半重载（客户端由 `dsh-client-hmr` 自动热替换）。
  - 若需后台新起实例做隔离验证，先确认端口未被他人占用，记录启动的 PID 以便在 Cleanup 阶段精确终止；不要使用 `pkill` 按进程名误杀用户主会话。
- **直接源码启动命令**（`dev.sh` 底层等价命令）：
  ```sh
  cd deepseek-harness && pnpm dsh web --port 3080
  ```

## 4. Drive（功能驱动入口）

按 [features/README.md](features/README.md) 索引逐一驱动并验证用户视角行为。界面驱动一律走脚本，不手点、不靠人读：

```sh
./docs/verify/scripts/run.sh web-boot              # 证据默认落 home-repos/scratch/tasks/<日期>-manual-verify/verify
./docs/verify/scripts/run.sh web-boot /abs/out     # 或显式指定本次任务的证据目录
```

- 脚本组成：`scripts/lib.js`（助手，被 `run.sh` 拼接到前面）+ `scripts/<feature>.js`（一个 feature 一个），由 `ego-browser nodejs` 执行；脚本自己打印 `PASS`/`FAIL` 并设退出码（0/1），因此第二次跑不需要人判断。
- 输出的**首行固定为 `commit=<sha>`**（工作区有未提交改动时带 `-dirty`），对应当前证据属于哪一轮代码；`evidence` 契约把「首行标识与本轮不符」直接判为旧证据。
- `ego-browser nodejs` 只接受 `-e` 或 stdin，且进程 cwd 是 `/`、不继承 shell 环境变量，所以脚本里**不能写相对路径**——`run.sh` 会把 `__VERIFY_ROOT__` / `__VERIFY_OUT__` / `__VERIFY_URL__` 替换成绝对路径再执行。
- 新增或修改 feature 的驱动：先在 `features/<name>.md` 写清三段式（用户动作 → 精确命令 → 字面量判定），再补 `scripts/<name>.js`。**同一 feature 第二次被验证前必须已脚本化**，散文驱动只允许用一次。
- 本机没有 Playwright / tmux；Electron 与 Web 走 `ego-browser`，纯接口走 `curl`/`node` 真命令，需要 PTY 时才用 `script -q`。

## 5. Evidence（脱敏证据落盘）

- 证据保存至：`../../scratch/tasks/<yyyy-mm-dd>-<slug>/verify/`（即 `home-repos/scratch/tasks/.../verify/`，脱离 Worktree 生命周期）。
- 建议保存文件：`doctor.txt`、`compat-check.txt`、脚本 stdout 原文 `<feature>.log`、脚本自动截图 `*.png`、接口脱敏响应摘要 `api-checks.json`。
- 每条 AC 的「证据」列必须能指向上面的文件（或脚本输出的具体 `PASS` 行），不接受「已人工确认」。

## 6. Cleanup（清理规则）

- 删除本次验证在看板中创建的临时测试任务/工单，以及临时新建的测试 Worktree；
- 仅终止本次验证启动且记录了 PID 的后台进程；
- **绝不清理** `home-repos/scratch/tasks/<slug>/verify/` 下的证据文件（由人工验收后随 `clean-scratch.sh` 按 7 天 TTL 自动过期）。
