# DSH Verify Feature Map

按用户视角索引 `repos/dsh` 需重点验证的功能与狗粮闭环场景。

| Feature | 说明 | 文档 |
|---|---|---|
| Harness 与插件兼容性 | 验证 `deepseek-harness` 产物对齐、仓库卫生门禁及全插件 typecheck / build / vitest | [harness-plugin-compat.md](harness-plugin-compat.md) |
| Web 启动与侧栏渲染 | 验证 `dsh web` 启动、侧栏自建插件入口、深浅色 token 与零控制台报错 | [web-boot-and-sidebar.md](web-boot-and-sidebar.md) |
| External Agents 对话输入 | 验证按 Agent 过滤模型、权限切换与 `/` 实时命令探测 | [external-agents-composer.md](external-agents-composer.md) |
| Dsh Manager 极简管家 Hub | 验证固定主 Session 锚定、`home-repos/memory/` 长期记忆与跨独立 Session 通讯桥 | [dsh-manager-steward.md](dsh-manager-steward.md) |
