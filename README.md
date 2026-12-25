# AI-Center · 作品展架 / 本地项目启动台

> 把散落在电脑各处的 AI 实验与本地开发项目收进同一面展架：看得见封面与说明、一键启动运行、随时回溯进展，数据全部留在本地。

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)](https://fastify.dev/)

---

## 项目定位

用 AI 写出来的项目往往分散在桌面、下载目录、工作区等不同路径下。时间一长，很容易忘记每个项目是做什么的、怎么启动、做到哪一步了。

**AI-Center（作品展架）** 是一个纯本地运行的 Web 工作台与项目启动台，面向个人开发者与 AI 创作者：

- **统一收纳**：无需移动或整理原有目录，通过粘贴路径、目录选择器、父目录扫描或家目录限深扫描导入任意路径下的项目。
- **即看即用**：每个项目以卡片呈现，点开抽屉默认进入「配置看板」，分区列清该项目的启动方式、环境变量、MCP 接入、工具链与关键文件；再切到 README、AI 解读、运行日志与开发笔记。
- **静默追踪**：后台低侵入感知 Git 提交、分支切换、依赖与版本变更，自动沉淀成可搜索的时间线与工作片段。

---

## 核心特点

- **作品展架卡片墙**：支持按阶段（已完成 / 开发中 / 实验 / 搁置）与「运行中」状态筛选，提供深色 / 浅色主题切换与 `⌘K` / `Ctrl+K` 快捷搜索。
- **项目地图（`PROJECT_MAP.md`）可视化追踪**：每个被监控项目各自维护一份结构化 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`），AI-Center 自动监听解析并在卡片与详情抽屉中展示模块进度条、当前聚焦、阻塞卡点、下一步计划与快照 Diff 演变时间线；同时支持通过 MCP 工具 `update_project_map` 写回同步。配套提供开箱即用的 Antigravity 全局插件（见 [`plugins/project-map/`](./plugins/project-map/README.md)）。
- **一键启停与端口识别**：内置本地进程运行器，一键启动 / 停止项目并实时流式查看终端日志；自动提取运行端口与预览地址，同时支持检测该项目在外部终端中已监听的本地端口。
- **快捷打开 Finder / 终端 / Cursor**：在展架卡片与详情抽屉中一键直达项目目录、系统终端或 Cursor 编辑器。
- **项目封面与网页截图**：支持上传本地图片、剪贴板直接粘贴图片，或对本地运行中的网页一键截取封面图（无封面时自动展示渐变横幅与图标徽章）。
- **AI 项目解读**：一键生成中文项目摘要、核心功能要点与推荐运行命令；可在设置中接入任意 OpenAI 兼容接口，未配置或调用失败时自动降级为本地启发式分析，开箱即用。
- **多命令与 `.env` 键名检查**：自动识别 `package.json`、Python、Go、Rust 等项目的常用脚本（`dev` / `start` / `build` / `test` 等）并支持自定义快捷命令；自动扫描 `.env` / `.env.example` / `.env.local` 检查环境变量键名是否已配置。
- **每个项目的配置看板**：点击任意项目默认进入「配置看板」，把每个应用各不相同的配置分块列清 —— 启动与运行、常用命令、环境变量、接入与外部服务（MCP 配置片段）、工具链与设备（如串口、ADB、虚拟环境）、配置文件与目录。自动识别文档里的环境变量、MCP JSON、快速开始命令与脚本变量；自动检测串口设备、本地工具是否就绪；还可为每个项目补充自定义配置清单与配置备注（勾选完成、可编辑），清晰看到差异与待办。
- **GitHub 与线上链接**：自动识别 `git remote` 仓库地址并规范化为 HTTPS 链接，支持补充线上部署地址，在卡片与抽屉中一键跳转。
- **后台静默追踪与 FTS5 全局搜索**：基于 `chokidar`（macOS FSEvents）与定时巡检，结合 Git / Manifest / Changelog / FileTree 只读采集和快照差异，自动聚合工作片段；内置 SQLite FTS5 虚表，跨项目全文检索项目名、说明、提交记录与笔记，状态变更通过 SSE 实时推送到界面。

---

## 本地安全与隐私设计

AI-Center 专为个人本机使用设计，默认采用纵深本地安全策略：

- **仅监听回环地址**：服务固定绑定 `127.0.0.1`（默认端口 `8787`），不向局域网或公网暴露。
- **Host 白名单校验**：服务端拦截所有非 `127.0.0.1` / `localhost` 的请求头，防止 DNS Rebinding 攻击。
- **严格同源校验**：不开放宽泛 CORS；所有写接口（`POST` / `PATCH` / `PUT` / `DELETE`）及敏感读接口（`/api/fs/*`、`/api/discovery/*`）均校验 `Origin` 与 `Sec-Fetch-Site`，阻断浏览器跨站调用。
- **路径与操作边界防护**：
  - 目录浏览接口限制在用户主目录（`$HOME`）与已配置扫描根内，拒绝越界探测。
  - 封面图读写严格校验 `projectId`、图片 MIME 类型（仅允许 PNG / JPEG / WebP）与 5MB 大小上限。
  - 网页截图仅允许访问 `localhost` / `127.0.0.1` 的 HTTP(S) 地址，并通过 `execFile` 直接调用浏览器进程，杜绝命令注入。
- **`.env` 仅检键名、不读明文**：环境变量检查仅解析键名及「是否已填写」状态，绝不向前端返回或向日志输出任何密钥明文。
- **数据全留本机、目录全程只读**：SQLite 数据库（`data/ledger.db`）与封面图（`data/covers/`）均保存在本地且已加入 `.gitignore`；对被监控项目目录仅执行只读采集，Git 命令附带 `--no-optional-locks` 与 `GIT_OPTIONAL_LOCKS=0`，不干扰用户仓库。

---

## 快速开始

### 环境要求

- **Node.js >= 22**（建议 macOS；数据库优先使用 `better-sqlite3`，若原生编译失败会自动回退至 Node.js 22 内置 `node:sqlite`）
- **Git CLI**（用于采集 Git 仓库提交、分支与远程地址）

### 安装与运行

```bash
# 1. 克隆仓库
git clone https://github.com/whathegithub/AI-Center.git
cd AI-Center

# 2. 安装依赖
npm install

# 3. 构建前后端产物
npm run build

# 4. 启动本地服务（默认 http://127.0.0.1:8787）
npm start
```

启动后在浏览器打开 `http://127.0.0.1:8787` 即可使用。

### 开发模式

在两个终端中分别启动后端（带热重载）与前端开发服务器：

```bash
# 终端 1：启动后端 API 服务（127.0.0.1:8787）
npm run dev:server

# 终端 2：启动 Vite 前端（127.0.0.1:5173，自动代理 /api 到 8787）
npm run dev:web
```

### 运行测试

```bash
npm test
```

### 可选环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 本地 HTTP 服务监听端口 |
| `LEDGER_DATA_DIR` | `./data` | SQLite 数据库与封面图的本地存储目录 |

---

## 目录结构

```text
AI-Center/
├── README.md
├── PLAN.md                      # 架构与数据模型设计文档
├── plugins/
│   └── project-map/             # 配套 Antigravity 插件（全局 PROJECT_MAP.md 协作规则 + 图标）
├── package.json                 # 脚本与依赖配置
├── vite.config.ts               # 前端构建与 /api 代理配置
├── tsconfig.json                # 前端 TypeScript 配置
├── tsconfig.server.json         # 服务端 TypeScript 构建配置
├── server/
│   ├── index.ts                 # 服务入口：Fastify + 静态托管 + SSE + 调度器
│   ├── config.ts                # 路径、端口、默认忽略规则与设置项
│   ├── security.ts              # Host 白名单与同源安全中间件
│   ├── sse.ts                   # SSE 实时事件广播中心
│   ├── types.ts                 # 服务端共享类型定义
│   ├── api/routes.ts            # REST API 路由
│   ├── analyzer/index.ts        # AI 项目解读与本地启发式分析
│   ├── configBoard.ts           # 配置看板：启动/命令/环境变量/MCP/工具链/配置文件自动探测
│   ├── runner/
│   │   ├── index.ts             # 本地进程启停与日志流管理
│   │   └── inspect.ts           # 命令识别、.env 键名检查、外部端口探测与封面截图
│   ├── collectors/              # watcher、git、manifest、changelog、filetree、scheduler
│   ├── diff/index.ts            # 快照对比与语义事件生成
│   ├── dossier/                 # 项目身份提取与工作片段聚合
│   ├── discovery/index.ts       # 目录浏览、容器扫描与家目录扫描
│   ├── db/                      # SQLite 适配层、Schema 迁移与 FTS5 检索
│   ├── configBoard.test.ts      # 配置看板自动探测与 API 测试
│   └── ledger.test.ts           # 服务端单元测试
├── web/
│   ├── index.html
│   └── src/
│       ├── App.tsx              # 作品展架主界面（筛选、搜索、主题、SSE）
│       ├── api.ts               # 前端 API 客户端与类型定义
│       └── components/
│           ├── ProjectCard.tsx      # 展架卡片（封面、状态、快捷操作）
│           ├── ProjectDrawer.tsx    # 项目详情抽屉（说明书、AI解读、运行与日志、笔记、动态）
│           ├── ConfigBoard.tsx      # 配置看板（自动检测清单 + 自定义配置项与备注）
│           ├── AddProjectModal.tsx  # 项目导入弹窗（粘贴路径 / 浏览 / 扫描）
│           ├── SettingsModal.tsx    # 全局设置与模型配置弹窗
│           └── MarkdownView.tsx     # README Markdown 渲染
└── data/                        # 本地 SQLite 与封面图（不入库，已 .gitignore）
```

---

## 技术栈

| 模块 | 技术选型 | 说明 |
| --- | --- | --- |
| 运行时与语言 | Node.js >= 22 · TypeScript 5.7 | 前后端统一 ESM + TypeScript |
| 后端框架 | Fastify 5 · `@fastify/static` · Zod 3 | 轻量 HTTP API、静态托管与参数校验 |
| 数据存储与搜索 | `better-sqlite3`（回退 `node:sqlite`）· SQLite FTS5 | 单文件本地持久化与全文检索 |
| 文件与仓库感知 | `chokidar` 4 · Git CLI（`execFile`） | macOS FSEvents 文件监听与只读 Git 采集 |
| 实时通信 | Server-Sent Events（SSE） | 进程日志、运行状态与项目事件实时推送 |
| 前端界面 | React 19 · Vite 6 · Tailwind CSS 4 · `lucide-react` | 响应式卡片展架与深浅色主题 |
| 测试与开发工具 | `node:test` · `tsx` | 原生测试运行器与零配置 TS 热重载 |
