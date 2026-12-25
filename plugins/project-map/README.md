# Project Map Tracker · Antigravity Plugin

> 让每个本地项目自带一份通俗易懂的 `PROJECT_MAP.md` 项目地图：由 AI 在每次实质开发后顺手更新，配合 [AI-Center](https://github.com/whathegithub/AI-Center) 自动监听解析、展示进度条与模块演变时间线。

## 插件提供什么

启用后，Antigravity 会在你本机的所有项目工作区自动加载一条全局协作规则（`rules/AGENTS.md`）：

- **开工前读图**：自动先读当前项目的 `PROJECT_MAP.md`（或 `.ai/PROJECT_MAP.md`），秒懂当前进展、聚焦事项与卡点；
- **收尾时更新**：仅在产生实质代码改动、模块状态变化、新卡点或关键架构决策时顺手更新，闲聊与纯问答不打扰；
- **覆盖式全景**：始终保持 60–100 行精炼现状，不写成流水账；历史演变交由 AI-Center 快照 Diff 自动沉淀；
- **零密钥泄漏**：强制禁止写入任何 API Key、Token、私钥或 `.env` 明文。

---

## 安装方式

### 方式一：使用 Antigravity CLI（推荐）

克隆仓库后运行：

```bash
git clone https://github.com/whathegithub/AI-Center.git
agy plugin install ./AI-Center/plugins/project-map
```

### 方式二：手动放入 Antigravity 插件目录

将 `plugins/project-map` 整个目录复制到以下任一位置即可自动生效：

- **全局生效（推荐，覆盖本机所有项目）**：
  - macOS / Linux：`~/.gemini/config/plugins/project-map/`
  - Windows：`%USERPROFILE%\.gemini\config\plugins\project-map\`
- **仅单个项目生效（可随团队仓库提交）**：
  - `<your-project>/.agents/plugins/project-map/`

---

## `PROJECT_MAP.md` 标准格式示例

在需要追踪的项目根目录（或 `.ai/PROJECT_MAP.md`）放置如下结构的文件即可被 AI 与 AI-Center 共同读写：

```markdown
---
stage: wip
progress: 65
focus: 联调流式音频推理与延迟优化
updated_at: 2026-12-25
---

# 项目地图 · DemoApp

## 一句话状态
离线语音合成工具，基础引擎已跑通，正在优化流式首包延迟。

## 模块进展
- [x] **模型加载器** — 支持量化权重秒级加载
- [-] **流式推理管道** — 已跑通首包输出，延迟优化中
- [!] **Android JNI 封装** — 卡在 arm64-v8a 符号冲突
- [ ] **UI 调试面板** — 待开始

## 下一步
1. 排查 JNI 符号冲突
2. 补齐端侧延迟基准测试

## 关键决策 / 避坑
- 采用双缓冲队列避免音频播放抖动
```

> 提示：不想将 `PROJECT_MAP.md` 提交到远端 Git 的项目，可将其路径加入本机的 `.git/info/exclude`。
