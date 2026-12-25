---
stage: wip
progress: 75
focus: 完成 Project Map 改动提交发布，并补齐 Windows 兼容性测试与常驻启动体验
updated_at: 2026-12-25
---

# 项目地图 · AI-Center

## 一句话状态
纯本地运行的 AI 项目展架、启动台与进展账本（Node.js 22+ / Fastify / React 19 / SQLite）。核心收纳、运行器、配置看板、Runbook、MCP 上报与多项目 `PROJECT_MAP.md` 自动追踪均已上线可用，当前聚焦跨平台测试收口与开源发布。

## 模块进展
- [x] **作品展架、目录发现与 FTS5 检索** — 支持粘贴路径、目录浏览与家目录限深扫描导入，卡片按阶段/运行态/未读筛选，支持封面上传/截图与 `Ctrl+K` 全文检索
- [x] **后台静默采集与快照 Diff 引擎** — 基于 `chokidar` 实时监听与定时巡检，只读采集 Git、Manifest、Changelog、FileTree 并自动聚合工作片段、通过 SSE 实时刷新前端
- [x] **本地进程运行器与配置看板** — 支持一键启停与实时终端日志流、自动识别运行端口与常用脚本、`.env` 仅检键名（不读明文）、工具链与 MCP 自动探测及手动待办清单
- [x] **30 秒 Runbook 与 AI 接力上下文** — 支持 OpenAI 兼容接口或本地启发式提炼项目定位/前置准备/坑点/下一步，可一键复制上下文并按确认显式写入 `.ai-context.md` 或 `AGENTS.md`
- [x] **本地 MCP 服务端与状态上报** — 提供 `get_project_context`、`update_project_map`、`report_progress`、`report_note`、`report_checklist_item`、`report_runtime` 工具，统一拦截疑似密钥明文
- [x] **项目地图（Project Map）追踪与 Antigravity 插件** — 自动监听每个被监控项目自身的 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`），在卡片与抽屉展示进度条、模块状态与演变 Diff，并已在 `plugins/project-map/` 打包配套 Antigravity 全局插件
- [-] **Windows 兼容与自动化测试收口** — 生产构建与 `server/projectMap.test.ts` 已在 Node 24 + `node:sqlite` 下全部通过；`configBoard.test.ts` 与 `ledger.test.ts` 中仍有 4 条依赖 macOS `/dev` 串口与 bash 脚本的旧用例待做平台适配
- [ ] **版本提交发布与常驻运行脚本** — 提交本次 Project Map 特性与配套插件至 GitHub 仓库并打上 `antigravity-plugins` Topic，补充 Windows 下使用 Node 22+ 的一键常驻启动脚本

## 下一步
1. 检查并提交当前工作区中 Project Map 前后端、测试与 `plugins/project-map/` 改动，推送到 GitHub 后在仓库 About 中添加 `antigravity-plugins` Topic。
2. 适配 `server/configBoard.test.ts` 与 `server/ledger.test.ts` 中 4 条依赖 macOS/bash 环境的测试用例，使 `npm test` 在 Windows 下也能全绿通过。
3. 增加 Windows 友好的启动脚本（自动优先选用 Node 22+ 运行时），避免系统默认旧版 Node 导致启动或测试失败。
4. 持续观察多项目 `PROJECT_MAP.md` 在日常开发中的自动刷新体验，按需优化卡片与时间线的展示细节。

## 关键决策 / 避坑
- **单一事实来源（SSOT）**：每个被监控项目各自维护目录内的 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`），AI-Center 默认只读监听解析；即使通过 MCP `update_project_map` 更新，也直接落盘到该项目文件后再触发采集，避免双向同步冲突。
- **覆盖式状态 + 快照 Diff**：`PROJECT_MAP.md` 始终只写精炼“当前现状”，不追加流水账；历史演变由 AI-Center 对比新旧快照自动生成 `project_map_updated` 事件。
- **本地纵深安全边界**：服务仅绑定 `127.0.0.1` 并做 Host 白名单与同源校验；`.env` 仅检键名不读明文；LLM 推荐的启动命令不自动覆盖 `run_command`；所有 MCP 写接口强制拦截疑似密钥/Token。
- **Node 运行时与数据库回退**：要求 Node.js >= 22（`better-sqlite3` 不可用时自动回退至内置 `node:sqlite`）；在 Windows 机器上若全局 `PATH` 指向旧版 Node，需显式使用 Node 22/24 可执行文件启动或构建。
- **热更新需重启后端进程**：重新 `npm run build` 后，静态前端会随刷新立刻生效，但新增的后端路由与采集器需重启 `node dist/server/index.js` 才会加载。
