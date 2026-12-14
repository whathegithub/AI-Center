# AI 项目账本 · 完整方案

> 暂名「AI 项目账本」（ai-dev-ledger）。本文是方案定稿，只描述设计，不含实现。
> 讨论日期：2026-12-12

---

## 1. 背景与目标

### 1.1 要解决的问题

用 AI 开发的各个项目分别位于不同的独立路径下（单个项目完整在一个目录内，不同项目分布在不同路径，没有统一的公共父目录）。时间一长会忘：做过什么、进展到哪、为什么停。

### 1.2 目标

一个只在本机运行的网页应用，作为这些项目的长期账本：

1. 自动感知每个项目发生了什么（代码、提交、版本与依赖、文件变动）。
2. 把零散变动整理成可回溯的进展档案。
3. 随时回答三个问题：这个项目是做什么的、现在做到哪了、自上次查看之后发生了什么。

### 1.3 非目标（一期不做）

- 任务看板、工单、团队协作。
- 对被监控目录的任何写操作。
- 远端 GitHub 的 Issue / PR / Release 监控。
- 服务运行状态监控。
- 多设备同步。

### 1.4 关键认识

自动感知能准确记下「改了什么」，但记不住「为什么」。所以设计分两层：

- **事实层**：全自动，靠采集与快照对比。
- **意义层**：靠结构化摘要，加上少量手记补齐。

---

## 2. 核心概念

| 概念 | 含义 |
| --- | --- |
| 项目 Project | 一个目录，归一化后的真实路径作为唯一标识 |
| 档案 Dossier | 项目的长期记录：身份、状态、时间线、笔记；与路径解耦 |
| 快照 Snapshot | 某一时刻采集到的项目状态 |
| 事件 Event | 相邻两次快照之间的语义差异 |
| 工作片段 Work Session | 同一项目内连续活动聚合而成的一段 |
| 游标 Cursor | 上次查看时间（`last_seen_at`） |
| 采集器 Collector | 一类只读信号来源（git、manifest、changelog、filetree……） |

---

## 3. 整体架构

```
被监控目录（全程只读）
   │
   ├─ 文件监听（FSEvents + 防抖 + 忽略规则）
   ├─ Git 采集（git CLI）
   ├─ 清单解析（manifest / version / changelog / lock）
   └─ 文件树快照（仅非 git 目录）
   │
   ▼
项目快照 ──对比上一份──▶ 语义事件 ──▶ SQLite
                                          │
                                     SSE 实时推送
                                          ▼
                                     网页看板
```

| 层 | 职责 |
| --- | --- |
| 采集层 | 各采集器只负责「读出当前状态」，不产生事件 |
| 差异层 | 新旧快照对比，生成带去重键的语义事件 |
| 档案层 | 工作片段聚合、游标、摘要、笔记、停滞判定 |
| 发现层 | 目录选择器、容器扫描、家目录扫描、路径失效处理 |
| 服务层 | 本地 HTTP API + SSE |
| 界面层 | 四个主页面 + 设置 |

---

## 4. 感知层

### 4.1 采集器

**FileWatcher**

- chokidar 4（macOS 走 FSEvents），每个项目一个独立工作区 watcher。
- 防抖：1 秒静默后触发一次采集（可配）。
- 工作区 watcher 完全忽略 `.git`；另外单独起一个轻量 git 元数据 watcher，先通过 `git rev-parse --git-dir`（worktree 场景同时关注 `--git-common-dir`）解析出真实 git 目录（兼容 `.git` 为文件的 worktree / submodule），再以目录路径方式（chokidar 4 不支持 glob，不写 `.git/refs/**`）监听 `HEAD`、`index`、`packed-refs` 与 `refs` 目录。开销很小，让提交、切分支、打 tag 也能秒级感知。
- 默认忽略：`.git`、`node_modules`、`dist`、`build`、`out`、`target`、`.venv`、`venv`、`__pycache__`、`.next`、`.nuxt`、`.cache`、`coverage`、`vendor`、`Pods`、`.turbo`、`.idea`、`.DS_Store`、`*.log`。
- 上限：单项目监听文件数超过 50,000 时停止监听，降级为纯巡检并在界面提示。

**GitCollector**（直接调用 git CLI，不引入 git 库）

- 调用方式：`git -C <path> --no-optional-locks …`，环境变量 `GIT_OPTIONAL_LOCKS=0`，超时 10 秒，单项目内串行。
- 采集内容：是否为仓库、当前分支（兼容空仓库 unborn HEAD 与 detached HEAD）、HEAD hash、各分支上次见到的 tip 映射（`branch_tips`）、未提交改动列表（`status --porcelain=v2 --branch`）、tag 列表、同一分支内上次 tip 到当前 HEAD 之间的提交（`log <old>..<new> --numstat`，上限 50 条，超出则记一条「另有 N 个提交」）。
- 切分支判定：当两次快照的当前分支发生变化时，仅生成 `branch_switch`，**不拿旧分支 HEAD 与新分支 HEAD 做提交差或 `head_reset` 判定**；仅在该目标分支已有历史 tip 记录且前进时，才补充该分支的新增提交。

**ManifestCollector**

- 解析：`package.json`、`pyproject.toml`、`requirements.txt`、`go.mod`、`Cargo.toml`、`pom.xml`、`build.gradle`、`composer.json`、`Gemfile`。
- 抽取：version 字段；依赖映射 name → version（区分 dependencies / devDependencies 等 scope）。
- lock 文件（`package-lock.json`、`pnpm-lock.yaml`、`yarn.lock`、`poetry.lock`、`uv.lock`、`Cargo.lock`、`go.sum`）只记哈希变化，作为低优先级信号，默认不打扰。

**ChangelogCollector**

- 记录 `CHANGELOG.md` 的内容哈希。

**FileTreeCollector**（仅非 git 目录）

- 限深 10 层、限 20,000 个文件，记录 path → (size, mtime)。
- 变化时对变更文件做内容哈希确认，避免误报。

### 4.2 两条节奏

| 节奏 | 触发 | 覆盖 |
| --- | --- | --- |
| 实时 | 文件事件 → 防抖 → 采集该项目 | 工作区改动、提交、切分支、打 tag |
| 巡检 | 默认每 120 秒采集所有 active 项目（可配） | 依赖与版本变化、监听丢失的校正、超时工作片段封口 |

并发：全局最多 3 个项目同时采集，单项目内串行。

### 4.3 基线与历史回填

- **基线**：首次导入时采集一次作为基线快照，不产生「变动」事件，避免一添加就刷屏。
- **历史回填**（事件标记 `backfill = 1`，不计入未读）：
  - git：最近 200 条提交（可配）。
  - 依赖与版本：没有历史来源，不回填。
- 回填的事件同样参与工作片段聚合，所以导入后时间线立刻有内容。

---

## 5. 事件模型

去重键统一按项目作用域生效（数据库约束为 `UNIQUE(project_id, dedupe_key)`，避免不同项目或 worktree 之间碰撞），并区分两类策略：

- **不可变实体事件**（`commit`、`tag_added`）：以实体自身标识去重，确保重跑/回填幂等。
- **状态跃迁事件**（`branch_switch`、`worktree_change`、`file_change`、`version_change`、`changelog_updated`、`dep_*`、`lockfile_changed`、`head_reset`、`path_*`）：附带本次快照序号或时间戳（`<snap>`），确保同一项目内「切回旧分支 / 版本回退 / 依赖反复变更」不会被历史去重键吞掉，同时单次快照差异内幂等。

| 类型 | 触发条件 | 关键字段 | 去重键（项目内唯一） |
| --- | --- | --- | --- |
| `commit` | 同分支 HEAD 前进（非切分支） | hash、author、date、subject、变更文件数、增删行数 | `commit:<hash>` |
| `head_reset` | 同分支 HEAD 改变且旧提交不在新历史中（reset / rebase） | branch、old、new | `head_reset:<old>:<new>:<snap>` |
| `branch_switch` | 当前分支变化 | from、to、head | `branch:<from>:<to>:<head>:<snap>` |
| `worktree_change` | 未提交改动集合变化 | added / modified / deleted（各上限 50）、total | `worktree:<集合哈希>:<snap>` |
| `file_change` | 非 git 目录的文件树变化 | 同上 | `file:<集合哈希>:<snap>` |
| `version_change` | manifest 的 version 字段变化 | file、from、to | `version:<file>:<from>:<to>:<snap>` |
| `tag_added` | 新增 tag | name、target | `tag:<name>:<target>` |
| `changelog_updated` | CHANGELOG 哈希变化 | file | `changelog:<file>:<hash>:<snap>` |
| `dep_added` / `dep_removed` / `dep_changed` | 依赖映射变化 | file、name、from、to、scope | `dep:<file>:<name>:<from>:<to>:<snap>` |
| `lockfile_changed` | lock 文件哈希变化（低优先级） | file | `lock:<file>:<hash>:<snap>` |
| `path_missing` / `path_restored` | 路径失效或恢复 | — | `path:<state>:<snap>` |

事件时间有两个字段：

- `occurred_at`：事件实际发生时间（能取到就用，例如 commit 的提交时间）。
- `detected_at`：本应用发现它的时间。

未读判定用 `detected_at`，时间线排序用 `occurred_at`。

---

## 6. 档案层

### 6.1 身份

| 字段 | 来源 |
| --- | --- |
| 名称 | 目录名 |
| 路径 | 添加时记录，归一化为真实路径 |
| 一句话说明 | README 首个非标题段落（截断 200 字），否则取 manifest 描述；可手动改写 |
| 技术栈 | manifest 类型 + 跟踪文件中出现最多的 3 种扩展名 |

### 6.2 状态卡（「做到哪了」）

- 当前分支、最新提交、未提交改动数。
- 未完成事项：代码中 TODO / FIXME 计数（可选）。
- 最后活跃时间。
- 置顶的「当前进展」笔记（手写，可选）。

### 6.3 工作片段聚合

- 规则：同一项目的事件按 `occurred_at` 排序，相邻间隔超过 2 小时（可配）即切分。
- 片段在静默超过阈值后由巡检器自动封口，写入 `ended_at` 并生成摘要。
- 片段指标：提交数、变更文件数、涉及的顶层目录（Top 5）、依赖变化。
- 摘要模板（结构化，不依赖模型）：

  > 2026-12-10 20:14–23:42 · 6 个提交 · 涉及 src/auth、src/api · 升级 2 个依赖

- 片段摘要可手动编辑（`edited = 1` 时后续重算不覆盖）。

### 6.4 上次查看游标

- 每个项目记录 `last_seen_at`。
- 未读 = `detected_at > last_seen_at` 且 `backfill = 0`。
- 打开项目档案页时先按旧游标标注「上次看到这里」，再推进游标；「上次之后」页提供「全部标为已读」。

### 6.5 笔记

类型：`progress`（进展）、`decision`（决策）、`abandon`（弃坑原因）、`milestone`（里程碑）。其中一条 progress 可置顶为「当前进展」。

### 6.6 摘要

- 默认：结构化摘要（见 6.3），核心功能不依赖任何模型。
- 可选（M4）：把结构化内容交给大模型写成自然语言小结，按工作片段或按周生成。默认关闭；失败不影响主流程；结果可手动编辑。

### 6.7 停滞与归档

- `last_active_at` 距今超过 14 天（可配）标为「停滞」，在总览中置灰并排到后面。
- `paused`：保留档案，停止采集。
- `archived`：从总览默认隐藏。

---

## 7. 项目发现与导入

### 7.1 目录与项目识别

- `is_project(dir)`：存在 `.git`（目录或文件，兼容 worktree / submodule），或含任一 manifest。
- 容器扫描：只扫直接子目录（深度 1，可选 2），跳过忽略目录，最多返回 500 个候选。
- 路径归一：`fs.realpathSync.native`，macOS 下大小写不敏感去重；同一项目只导入一次。
- 若目录自身不是仓库但位于另一个 git 仓库内，按普通目录处理（文件树快照），避免把父仓库的提交算到它头上。

### 7.2 三种发现方式

| 方式 | 说明 |
| --- | --- |
| A. 目录选择器 | 服务端提供目录树浏览（浏览器拿不到真实路径），选中单个项目目录直接导入 |
| B. 容器扫描 | 选一个父目录，扫一层或两层，列出候选（标注是否已导入），勾选导入 |
| C. 家目录限深扫描 | 手动触发，深度不超过 4，排除 `Library`、`node_modules` 等，用于找回遗忘在不同路径下的项目（较慢且 macOS 可能弹权限，不自动跑） |

另外支持直接粘贴路径导入。

每个项目独立记录自己的路径，扫描根也是一个列表，不假设项目有公共父目录。

### 7.3 路径失效

- 巡检发现路径不存在：`path_state = missing`，停止监控，发 `path_missing` 事件。
- 档案、时间线、笔记全部保留。
- 可手动「重新指向」新路径，或直接归档。
- 路径恢复时发 `path_restored`。

---

## 8. 页面与交互

### 8.1 上次之后（首页）

- 所有项目的未读变动按项目分组，组头显示项目名与一行状态摘要。
- 每条事件一行：时间、类型图标、标题，可展开查看详情。
- 操作：标为已读、打开档案页。

### 8.2 全部项目

- 卡片：名称、一句话说明、技术栈标签、当前分支、最后活跃时间、未读数、停滞标记。
- 排序：默认按最后活跃倒序，停滞靠后。
- 操作：置顶、分组标签、暂停、归档。

### 8.3 项目档案页

- 状态卡：做什么、做到哪、当前进展。
- 进展时间线：按工作片段分组，每段一条摘要，可展开原始事件。
- 笔记区。
- 操作：编辑说明、添加笔记、编辑片段摘要、重新指向路径、暂停、归档。

### 8.4 搜索

单个输入框，跨项目检索提交消息、事件标题、笔记、项目名与说明。结果按项目分组，显示类型与时间。

### 8.5 发现与导入

三个入口加路径粘贴：直接粘贴路径、目录选择器、容器扫描结果、家目录扫描。

### 8.6 设置

巡检间隔、工作片段间隔、停滞天数、忽略规则、监听文件上限、通知开关、数据保留、模型摘要配置（M4）。

---

## 9. 数据模型（SQLite）

```sql
projects(
  id             TEXT PRIMARY KEY,
  path           TEXT NOT NULL,          -- 归一化真实路径（realpathSync.native）
  path_key       TEXT UNIQUE NOT NULL,   -- 去重键（macOS 下小写归一化）
  name           TEXT NOT NULL,
  summary        TEXT,                   -- 一句话说明
  summary_source TEXT,                   -- auto | manual
  stack          TEXT,                   -- JSON 数组
  status         TEXT NOT NULL,          -- active | paused | archived
  path_state     TEXT NOT NULL,          -- ok | missing
  pinned         INTEGER DEFAULT 0,
  tags           TEXT,                   -- JSON 数组
  last_seen_at   INTEGER,                -- 游标
  last_active_at INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

snapshots(
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  collector  TEXT NOT NULL,              -- git | manifest | changelog | filetree
  taken_at   INTEGER NOT NULL,
  payload    TEXT NOT NULL,              -- JSON
  PRIMARY KEY (project_id, collector)
);

events(
  id              INTEGER PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type            TEXT NOT NULL,
  dedupe_key      TEXT NOT NULL,
  occurred_at     INTEGER NOT NULL,
  detected_at     INTEGER NOT NULL,
  backfill        INTEGER DEFAULT 0,
  title           TEXT NOT NULL,
  payload         TEXT,                  -- JSON
  work_session_id INTEGER REFERENCES work_sessions(id) ON DELETE SET NULL,
  UNIQUE(project_id, dedupe_key)
);

work_sessions(
  id            INTEGER PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  commit_count  INTEGER DEFAULT 0,
  file_count    INTEGER DEFAULT 0,
  metrics       TEXT,                    -- JSON：top_dirs、dep_changes 等
  summary       TEXT,
  edited        INTEGER DEFAULT 0
);

notes(
  id         INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,              -- progress | decision | abandon | milestone
  content    TEXT NOT NULL,
  pinned     INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);

roots(
  id         INTEGER PRIMARY KEY,
  path       TEXT UNIQUE NOT NULL,
  depth      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

settings(key TEXT PRIMARY KEY, value TEXT);
```

核心索引：
- `events(project_id, backfill, detected_at)`（未读查询）
- `events(project_id, occurred_at DESC)`（时间线排序）
- `events(work_session_id)`（按片段查事件）
- `work_sessions(project_id, started_at DESC)`
- `UNIQUE(project_id) ON notes WHERE kind = 'progress' AND pinned = 1`（单项目至多一条置顶进展笔记）

搜索使用 SQLite FTS5 虚表，覆盖 `events.title`、`events.payload` 中的文本字段、`notes.content`、`projects.name`、`projects.summary`。

---

## 10. API 草案

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/projects` | 项目列表（含未读数、状态） |
| POST | `/api/projects` | 按路径导入（单个或批量） |
| PATCH | `/api/projects/:id` | 改说明、标签、状态、置顶、重新指向路径 |
| DELETE | `/api/projects/:id` | 移除项目及其档案 |
| POST | `/api/projects/:id/seen` | 更新游标 |
| GET | `/api/projects/:id/dossier` | 档案：状态卡 + 工作片段 + 笔记 |
| PATCH | `/api/work-sessions/:id` | 编辑工作片段摘要 |
| GET | `/api/events` | 事件查询，支持 project、type、since、limit |
| GET | `/api/events/unseen` | 「上次之后」数据 |
| POST | `/api/events/seen-all` | 全部标为已读 |
| POST | `/api/projects/:id/notes` | 添加笔记 |
| PATCH | `/api/notes/:id` | 编辑或置顶笔记 |
| DELETE | `/api/notes/:id` | 删除笔记 |
| GET | `/api/fs/list?path=` | 目录选择器：列出子目录 |
| GET / POST / DELETE | `/api/roots` | 管理已保存的扫描根 |
| POST | `/api/discovery/scan` | 容器扫描或家目录扫描（支持取消） |
| GET | `/api/search?q=` | 全局搜索 |
| GET | `/api/status` | 运行健康状态（watcher 降级、TCC 权限提示等） |
| GET | `/api/settings` / PUT | 设置 |
| GET | `/api/stream` | SSE 推送 |

---

## 11. 技术栈与工程结构

### 11.1 技术栈

| 部分 | 选择 | 理由 |
| --- | --- | --- |
| 运行时 | Node.js ≥ 22，TypeScript 5 | 前后端同语言 |
| HTTP | Fastify 5 + zod | 轻量，SSE 直接写原始响应 |
| 文件监听 | chokidar 4 | macOS FSEvents 封装成熟 |
| Git | `execFile` 调用 git CLI | 不引入 git 库，行为与用户一致 |
| 存储 | better-sqlite3 | 同步 API，稳定；安装失败时退回 Node 22 内置 `node:sqlite` |
| 搜索 | SQLite FTS5 | 无需额外服务 |
| 实时 | SSE | 比 WebSocket 简单，单向推送够用 |
| 前端 | Vite + React 19 + TypeScript + Tailwind CSS | 组件化，便于长期维护 |
| 启动 | `npm start` 单进程 | 同时提供 API 与构建后的前端 |

- 监听地址固定为 `127.0.0.1`，默认端口 `8787`（可配）。
- 本地安全防护：
  - 校验 `Host` 头白名单（仅允许 `127.0.0.1:<port>`、`localhost:<port>`），防止 DNS Rebinding。
  - 不开启宽泛 CORS；所有写接口及敏感读接口（`/api/fs/*`、`/api/discovery/*`）校验 `Origin` / `Sec-Fetch-Site` 为同源，防止浏览器中其他页面跨站调用。
  - `/api/fs/list` 默认限制在用户主目录（`$HOME`）及已配置的扫描根内，拒绝越界路径探测。
- 数据库放在项目目录下的 `data/ledger.db`，加入 `.gitignore`。
- 数据全部留在本机，不外发。

### 11.2 工程结构

```
ai_templete/
├── PLAN.md
├── package.json
├── server/
│   ├── index.ts              # 入口：HTTP + SSE + 调度
│   ├── config.ts
│   ├── db/                   # schema、迁移、数据库适配层
│   ├── collectors/           # watcher、git、manifest、changelog、filetree
│   ├── diff/                 # 快照 → 事件
│   ├── dossier/              # 工作片段、摘要、游标、停滞
│   ├── discovery/            # 目录选择器、容器扫描、家目录扫描
│   └── api/                  # 路由
├── web/
│   ├── src/pages/            # 上次之后、全部项目、档案页、搜索、发现、设置
│   └── ...
└── data/                     # SQLite，不入库
```

---

## 12. 里程碑与验收

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| M0 骨架 | 粘贴路径添加与移除项目、SQLite 持久化、SSE 通道、本地安全校验、全部项目页空壳 | 重启后项目仍在；页面能收到推送；非法 Host / 跨站写请求被拒绝 |
| M1 感知 | git、文件、manifest、changelog、文件树采集；快照对比；事件入库；事件流页 | 提交、切分支、切回旧分支、改文件、改依赖、打 tag 后，文件类 5 秒内、其余 2 分钟内出现对应事件；重启后不重复不丢；非 git 目录能感知文件增删改 |
| M2 档案 | 工作片段聚合、状态卡、游标与未读、笔记、结构化摘要、说明提取、技术栈识别 | 导入一个有 200 条提交的项目，时间线按片段显示历史；打开档案页可区分未读并清零；笔记与片段摘要可增删改 |
| M3 找回 | 「上次之后」页、搜索、目录选择器、容器扫描、家目录扫描、路径失效处理、停滞标记 | 扫指定父目录能列出候选并导入；把项目目录改名后看到「路径失效」且历史仍在；搜一个提交关键词能命中 |
| M4 体验 | 可选模型摘要、浏览器通知、忽略规则编辑、数据保留清理、开机自启 | 逐项可用；关闭模型摘要时主流程不受影响 |

---

## 13. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 大仓库事件风暴 | 忽略规则、防抖、监听文件数上限、事件折叠 |
| FSEvents 偶尔丢事件 | 定时巡检校正 |
| git 命令干扰用户仓库 | `--no-optional-locks`、`GIT_OPTIONAL_LOCKS=0`、只用只读命令、单项目串行、超时 |
| macOS 权限（TCC） | `Downloads`、`Documents`、`Desktop` 需要授权；启动时检测不可读路径并提示；开机自启需单独授权 |
| better-sqlite3 原生编译失败 | 封装薄 DB 适配层，退回 Node 22 内置 `node:sqlite` |
| 历史回填量大 | 每项目上限 200 条提交；批量事务写入 |
| 首次导入刷屏 | 基线快照 + `backfill` 标记 |
| 本地服务遭跨站调用或 DNS Rebinding | `Host` 白名单校验、同源 `Origin` / `Sec-Fetch-Site` 校验、`/api/fs/list` 默认限制在 `$HOME` 与已配置根内 |
| 模型摘要不可用或不可信 | 默认关闭；失败不影响主流程；摘要可手动编辑 |

---

## 14. 待定项

1. **模型摘要**：是否启用、用哪个模型。默认关闭。
2. **通知方式**：建议先用浏览器通知。
3. **应用名与端口**：暂名「AI 项目账本」，端口 `8787`。
4. **GitHub 远端**：是否纳入 Release / Issue / PR。默认不做。

---

## 附录 A：关键设计决策记录

| 决策 | 原因 |
| --- | --- |
| 记录快照差异，而不是堆原始文件事件 | 重启不丢、不重复，输出是语义化的 |
| 全程只读 | 不干扰用户仓库，不改被监控目录 |
| 本地网页看板 | 用户选定 |
| 多根、逐层扫描，不假设公共父目录 | 单个项目完整在一个路径下，但不同项目分布在不同路径，没有统一父目录 |
| 档案与路径解耦 | 路径失效或项目搬家时，历史不能丢 |
| 不绑定特定 AI 工具，只感知项目目录本身 | 项目内容由用户需求与落盘代码决定，与所用 AI 工具无关，避免私有格式耦合 |
| 导入时历史回填 | 让账本在导入当天就可回溯 |
| 结构化摘要优先，模型摘要可选 | 核心功能不依赖外部模型 |
