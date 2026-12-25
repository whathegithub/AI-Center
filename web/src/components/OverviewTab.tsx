import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Copy,
  Download,
  Edit3,
  FileCode2,
  Loader2,
  Pin,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  api,
  copyTextToClipboard,
  EVENT_TYPE_LABEL,
  formatDateTime,
  formatRelativeTime,
  type ConfigBoardPayload,
  type Dossier,
  type DrawerTab,
} from '../api';
import { ProjectMapCard } from './ProjectMapCard';

interface Props {
  dossier: Dossier;
  board: ConfigBoardPayload | null;
  onRefreshAll: () => Promise<void>;
  onSwitchTab: (tab: DrawerTab) => void;
  onRunCommand: (command: string) => Promise<void>;
  onApplyRunCommand: (command: string) => Promise<void>;
  onError: (msg: string) => void;
}

export function OverviewTab({
  dossier,
  board,
  onRefreshAll,
  onSwitchTab,
  onRunCommand,
  onApplyRunCommand,
  onError,
}: Props) {
  const { project, pinnedProgress, workSessions, orphanEvents } = dossier;

  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');

  const [editingProgress, setEditingProgress] = useState(false);
  const [progressDraft, setProgressDraft] = useState('');
  const [savingProgress, setSavingProgress] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [appliedCmd, setAppliedCmd] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [showContextPreview, setShowContextPreview] = useState(false);
  const [contextMarkdown, setContextMarkdown] = useState<string | null>(null);
  const [contextFileName, setContextFileName] = useState<string>('context.md');
  const [loadingContext, setLoadingContext] = useState(false);
  const [syncingMode, setSyncingMode] = useState<'file' | 'agents_section' | 'mcp' | null>(null);
  const [syncConfirmMode, setSyncConfirmMode] = useState<'file' | 'agents_section' | 'mcp' | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    setShowContextPreview(false);
    setContextMarkdown(null);
    setSyncConfirmMode(null);
    setSyncMessage(null);
    setEditingProgress(false);
    setEditingSummary(false);
  }, [project.id]);

  // Only surface real anomalies/todos on the first screen — zero green noise
  const alerts: Array<{ id: string; level: 'warn' | 'todo'; title: string; detail?: string }> = [];
  if (project.pathState === 'missing') {
    alerts.push({
      id: 'path-missing',
      level: 'warn',
      title: '项目目录路径已失效',
      detail: '可在「动态」底部重新指向新路径，历史记忆不会丢失',
    });
  }
  if (project.degradedWatcher) {
    alerts.push({
      id: 'watcher-degraded',
      level: 'warn',
      title: '文件监听已降级为定时巡检',
      detail: '该目录监听文件数超出上限',
    });
  }
  if (project.stalled && project.pathState === 'ok') {
    alerts.push({
      id: 'stalled',
      level: 'todo',
      title: `已超过活跃阈值（上次活跃 ${formatRelativeTime(project.lastActiveAt)}）`,
      detail: '可回顾下方 Runbook 或复制上下文给 AI 接力',
    });
  }
  if (board) {
    for (const section of board.sections) {
      for (const item of section.items) {
        if (item.tone === 'warn' || item.tone === 'todo') {
          alerts.push({
            id: `${section.id}:${item.id}`,
            level: item.tone,
            title: `${section.title} · ${item.label}${item.value ? ` (${item.value})` : ''}`,
            detail: item.detail ?? undefined,
          });
        }
      }
    }
  }
  const pendingManualItems = board?.manual.items.filter((i) => !i.done) ?? [];

  const profile = project.aiProfile;
  const runCmd = project.runCommand || project.detectedRunCommand || profile?.runCommand;
  const quickCommands =
    profile?.quickCommands && profile.quickCommands.length > 0
      ? profile.quickCommands
      : project.commands;

  const recentEvents = [
    ...workSessions.flatMap((s) => s.events),
    ...orphanEvents,
  ]
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .slice(0, 4);

  const flashCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } else {
      onError('复制到剪贴板失败，请手动选中复制');
    }
  };

  const handleSaveSummary = async () => {
    try {
      await api.patchProject(project.id, { summary: summaryDraft.trim() || null });
      setEditingSummary(false);
      await onRefreshAll();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleSaveProgress = async () => {
    const content = progressDraft.trim();
    if (!content) return;
    setSavingProgress(true);
    try {
      await api.addNote(project.id, { kind: 'progress', content, pinned: true });
      setProgressDraft('');
      setEditingProgress(false);
      await onRefreshAll();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSavingProgress(false);
    }
  };

  const handleAnalyze = async () => {
    setAnalyzing(true);
    try {
      await api.analyzeProject(project.id);
      await onRefreshAll();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setAnalyzing(false);
    }
  };

  const ensureContext = async (): Promise<{ markdown: string; fileName: string } | null> => {
    setLoadingContext(true);
    try {
      const res = await api.getContext(project.id);
      setContextMarkdown(res.markdown);
      setContextFileName(res.fileName);
      return res;
    } catch (err) {
      onError((err as Error).message);
      return null;
    } finally {
      setLoadingContext(false);
    }
  };

  const handleCopyContext = async () => {
    const res = await ensureContext();
    if (res) {
      await flashCopy('ctx', res.markdown);
    }
  };

  const handleDownloadContext = async () => {
    const res = contextMarkdown ? { markdown: contextMarkdown, fileName: contextFileName } : await ensureContext();
    if (!res) return;
    const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSyncContext = async (mode: 'file' | 'agents_section' | 'mcp') => {
    if (syncConfirmMode !== mode) {
      setSyncConfirmMode(mode);
      setTimeout(() => setSyncConfirmMode((prev) => (prev === mode ? null : prev)), 4500);
      return;
    }
    setSyncingMode(mode);
    setSyncMessage(null);
    try {
      const res =
        mode === 'mcp'
          ? await api.syncMcpProtocol(project.id)
          : await api.syncContext(project.id, mode);
      setSyncConfirmMode(null);
      setSyncMessage(
        mode === 'mcp' ? `已写入 MCP 主动上报协议到 ${res.fileName}` : `已写入 ${res.fileName}`,
      );
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSyncingMode(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. 关键告警区：仅在存在异常 / 缺失项时出现，不堆满屏绿色废话 */}
      {alerts.length > 0 ? (
        <section className="rounded-2xl border border-amber-300/70 dark:border-amber-500/35 bg-amber-50/75 dark:bg-amber-500/[0.08] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>需要留意的异常与缺失项（{alerts.length}）</span>
            </div>
            <button
              type="button"
              onClick={() => onSwitchTab('details')}
              className="text-[11px] text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
            >
              查看完整环境
            </button>
          </div>
          <ul className="space-y-1.5">
            {alerts.slice(0, 6).map((a) => (
              <li key={a.id} className="flex items-start gap-2 text-xs">
                <span
                  className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${
                    a.level === 'warn' ? 'bg-rose-500' : 'bg-amber-500'
                  }`}
                />
                <div className="min-w-0">
                  <span className="font-medium text-zinc-800 dark:text-zinc-100">{a.title}</span>
                  {a.detail && (
                    <span className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                      {a.detail}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {alerts.length > 6 && (
            <button
              type="button"
              onClick={() => onSwitchTab('details')}
              className="text-[11px] text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
            >
              还有 {alerts.length - 6} 项，前往「文档与环境」查看全部 →
            </button>
          )}
        </section>
      ) : board ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 px-3.5 py-2 text-[11.5px] text-zinc-500 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            未检测到缺失依赖或异常项
          </span>
          <button
            type="button"
            onClick={() => onSwitchTab('details')}
            className="text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            查看完整环境 →
          </button>
        </div>
      ) : null}

      {/* 2. 一句话定位 + 当前做到哪（置顶进展） */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              这是干嘛的
            </span>
            {!editingSummary && (
              <button
                type="button"
                onClick={() => {
                  setSummaryDraft(project.summary ?? '');
                  setEditingSummary(true);
                }}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <Edit3 className="w-3 h-3" />
                编辑
              </button>
            )}
          </div>
          {editingSummary ? (
            <div className="space-y-2">
              <textarea
                rows={3}
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                placeholder="用一句话记清这个项目的用途…"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingSummary(false)}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-500 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveSummary()}
                  className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                >
                  保存
                </button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-zinc-800 dark:text-zinc-100 leading-relaxed">
              {project.summary || profile?.purpose || (
                <span className="text-zinc-400">暂无说明，可点击右上角编辑或生成下方 Runbook</span>
              )}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-blue-200/80 dark:border-blue-500/30 bg-blue-50/60 dark:bg-blue-500/[0.08] p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
              <Pin className="w-3 h-3" />
              现在做到哪（置顶进展）
            </span>
            {!editingProgress && (
              <button
                type="button"
                onClick={() => {
                  setProgressDraft('');
                  setEditingProgress(true);
                }}
                className="text-[11px] text-blue-600 dark:text-blue-300 hover:underline cursor-pointer"
              >
                {pinnedProgress ? '更新' : '记录一下'}
              </button>
            )}
          </div>
          {editingProgress ? (
            <div className="space-y-2">
              <textarea
                rows={3}
                value={progressDraft}
                onChange={(e) => setProgressDraft(e.target.value)}
                placeholder="记下刚做完什么、下次回来从哪继续…"
                className="w-full rounded-lg border border-blue-300 dark:border-blue-500/40 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingProgress(false)}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-500 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingProgress || !progressDraft.trim()}
                  onClick={() => void handleSaveProgress()}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 text-white px-2.5 py-1 text-[11px] font-medium disabled:opacity-50 cursor-pointer"
                >
                  {savingProgress ? '保存中…' : '置顶保存'}
                </button>
              </div>
            </div>
          ) : pinnedProgress ? (
            <div className="space-y-1">
              <p className="text-sm text-zinc-800 dark:text-zinc-100 leading-relaxed whitespace-pre-wrap">
                {pinnedProgress.content}
              </p>
              <div className="text-[10px] text-blue-600/80 dark:text-blue-300/80">
                更新于 {formatRelativeTime(pinnedProgress.createdAt)}
              </div>
            </div>
          ) : (
            <p className="text-xs text-blue-700/75 dark:text-blue-300/75 leading-relaxed">
              还没有置顶进展。收工前花 5 秒记一句“下次从哪接着改”，两周后秒上手。
            </p>
          )}
        </div>
      </section>

      {/* 2.5. 项目地图（读取自被监控项目自己的 PROJECT_MAP.md） */}
      <ProjectMapCard project={project} onRefreshAll={onRefreshAll} onError={onError} />

      {/* 3. 30 秒 Runbook */}
      <section className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-violet-500" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              30 秒 Runbook
            </h3>
            {profile && (
              <>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    profile.source === 'llm'
                      ? 'bg-violet-500/12 text-violet-700 dark:text-violet-300 ring-1 ring-violet-500/25'
                      : 'bg-sky-500/12 text-sky-700 dark:text-sky-300 ring-1 ring-sky-500/25'
                  }`}
                >
                  {profile.source === 'llm' ? 'AI 提炼' : '本地启发式'}
                </span>
                <span className="text-[11px] text-zinc-400">
                  {formatRelativeTime(profile.analyzedAt)}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            disabled={analyzing || project.pathState === 'missing'}
            onClick={() => void handleAnalyze()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-700 dark:hover:bg-white text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium transition disabled:opacity-40 cursor-pointer"
          >
            {analyzing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                生成中…
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                {profile ? '重新生成 Runbook' : '生成 Runbook'}
              </>
            )}
          </button>
        </div>

        {/* Recommended start command */}
        {runCmd && (
          <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-[11px] text-zinc-500 shrink-0">推荐启动</span>
              <code className="font-mono text-xs text-zinc-900 dark:text-zinc-100 truncate">
                {runCmd}
              </code>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void flashCopy('run-cmd', runCmd)}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[11px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                {copiedKey === 'run-cmd' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                复制
              </button>
              {profile?.runCommand && profile.runCommand !== project.runCommand && (
                <button
                  type="button"
                  onClick={async () => {
                    await onApplyRunCommand(profile.runCommand!);
                    setAppliedCmd(true);
                    setTimeout(() => setAppliedCmd(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/15 px-2 py-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-200 cursor-pointer"
                >
                  {appliedCmd ? '已设为默认' : '设为默认命令'}
                </button>
              )}
              <button
                type="button"
                disabled={project.pathState === 'missing'}
                onClick={() => void onRunCommand(runCmd)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer"
              >
                <Play className="w-3 h-3 fill-current" />
                运行
              </button>
            </div>
          </div>
        )}

        {/* Quick commands */}
        {quickCommands.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-500">常用命令</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {quickCommands.slice(0, 6).map((c, idx) => (
                <div
                  key={`${c.label}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-zinc-700 dark:text-zinc-200 truncate">
                      {c.label}
                    </div>
                    <code className="block font-mono text-[10.5px] text-zinc-500 truncate">
                      {c.command}
                    </code>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void flashCopy(`qc-${idx}`, c.command)}
                      title="复制命令"
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      {copiedKey === `qc-${idx}` ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={project.pathState === 'missing'}
                      onClick={() => void onRunCommand(c.command)}
                      title="运行此命令"
                      className="p-1.5 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15 disabled:opacity-35 cursor-pointer"
                    >
                      <Play className="w-3 h-3 fill-current" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Structured Runbook details */}
        {profile ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            {profile.prerequisites && profile.prerequisites.length > 0 && (
              <div className="rounded-xl bg-amber-50/50 dark:bg-amber-500/[0.06] border border-amber-200/60 dark:border-amber-500/20 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                  运行前置准备
                </div>
                <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300 list-disc pl-4">
                  {profile.prerequisites.map((item, i) => (
                    <li key={i} className="leading-relaxed">{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {profile.gotchas && profile.gotchas.length > 0 && (
              <div className="rounded-xl bg-rose-50/50 dark:bg-rose-500/[0.06] border border-rose-200/60 dark:border-rose-500/20 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                  坑点与注意事项
                </div>
                <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300 list-disc pl-4">
                  {profile.gotchas.map((item, i) => (
                    <li key={i} className="leading-relaxed">{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {profile.features.length > 0 && (
              <div className="rounded-xl bg-zinc-50/70 dark:bg-zinc-950/40 border border-zinc-200/60 dark:border-zinc-800 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">
                  核心能力 / 产出
                </div>
                <ul className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400 list-disc pl-4">
                  {profile.features.map((item, i) => (
                    <li key={i} className="leading-relaxed">{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {profile.nextSteps && profile.nextSteps.length > 0 && (
              <div className="rounded-xl bg-indigo-50/50 dark:bg-indigo-500/[0.06] border border-indigo-200/60 dark:border-indigo-500/20 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                  建议下一步
                </div>
                <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300 list-disc pl-4">
                  {profile.nextSteps.map((item, i) => (
                    <li key={i} className="leading-relaxed">{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-zinc-400 leading-relaxed">
            点击右上角「生成 Runbook」，结合 README、脚本、`.env` 键名与项目结构提炼成一份「前置准备 / 常用命令 / 坑点 / 下一步」速查卡片（未配置 LLM 时自动使用本地分析）。
          </p>
        )}

        {/* Pending manual checklist shortcut */}
        {pendingManualItems.length > 0 && (
          <div className="pt-1 flex items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400 border-t border-zinc-100 dark:border-zinc-800">
            <span>还有 {pendingManualItems.length} 条手动前置待办未完成</span>
            <button
              type="button"
              onClick={() => onSwitchTab('notes')}
              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300 hover:underline cursor-pointer"
            >
              前往「笔记与待办」
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </section>

      {/* 4. AI 接力：一键复制上下文 / 可选显式同步到项目文件 */}
      <section className="rounded-2xl border border-indigo-200/80 dark:border-indigo-500/30 bg-gradient-to-br from-indigo-50/70 via-white to-violet-50/40 dark:from-indigo-500/[0.09] dark:via-zinc-900 dark:to-violet-500/[0.05] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <FileCode2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              AI 接力上下文
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              把项目定位、置顶进展、告警项、Runbook 和坑点打包成 Markdown，直接贴给 Cursor / Claude Code 续写。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={loadingContext}
              onClick={() => void handleCopyContext()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 cursor-pointer"
            >
              {copiedKey === 'ctx' ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  已复制
                </>
              ) : (
                <>
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  {loadingContext ? '生成中…' : '复制 AI 上下文'}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!showContextPreview && !contextMarkdown) {
                  await ensureContext();
                }
                setShowContextPreview((v) => !v);
              }}
              className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              {showContextPreview ? '收起预览' : '预览'}
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadContext()}
              title="下载 Markdown 上下文文件"
              className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Optional explicit write to monitored directory */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-indigo-200/50 dark:border-indigo-500/20 text-[11px]">
          <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
            <ShieldAlert className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            默认对项目目录保持只读；仅在点击右侧按钮并确认后写入：
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={syncingMode !== null || project.pathState === 'missing'}
              onClick={() => void handleSyncContext('file')}
              className={`rounded-lg px-2 py-1 font-medium transition cursor-pointer disabled:opacity-40 ${
                syncConfirmMode === 'file'
                  ? 'bg-amber-600 text-white'
                  : 'border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800'
              }`}
            >
              {syncingMode === 'file'
                ? '写入中…'
                : syncConfirmMode === 'file'
                  ? '再次点击确认写入 .ai-context.md'
                  : '写入 .ai-context.md'}
            </button>
            <button
              type="button"
              disabled={syncingMode !== null || project.pathState === 'missing'}
              onClick={() => void handleSyncContext('mcp')}
              className={`rounded-lg px-2 py-1 font-medium transition cursor-pointer disabled:opacity-40 ${
                syncConfirmMode === 'mcp'
                  ? 'bg-amber-600 text-white'
                  : 'border border-indigo-200 dark:border-indigo-500/30 bg-white dark:bg-zinc-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10'
              }`}
            >
              {syncingMode === 'mcp'
                ? '写入中…'
                : syncConfirmMode === 'mcp'
                  ? '再次点击确认写入 MCP 协议'
                  : '接入 MCP 协议'}
            </button>
            <button
              type="button"
              disabled={syncingMode !== null || project.pathState === 'missing'}
              onClick={() => void handleSyncContext('agents_section')}
              className={`rounded-lg px-2 py-1 font-medium transition cursor-pointer disabled:opacity-40 ${
                syncConfirmMode === 'agents_section'
                  ? 'bg-amber-600 text-white'
                  : 'border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800'
              }`}
            >
              {syncingMode === 'agents_section'
                ? '同步中…'
                : syncConfirmMode === 'agents_section'
                  ? '再次点击确认更新 AGENTS.md'
                  : '同步到 AGENTS.md'}
            </button>
          </div>
        </div>

        {syncMessage && (
          <div className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            ✓ {syncMessage}
          </div>
        )}

        {showContextPreview && contextMarkdown && (
          <pre className="max-h-64 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-700 bg-zinc-950 text-zinc-100 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
            {contextMarkdown}
          </pre>
        )}
      </section>

      {/* 5. 最近改动预览 */}
      {recentEvents.length > 0 && (
        <section className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">最近改动</h3>
            <button
              type="button"
              onClick={() => onSwitchTab('activity')}
              className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
            >
              查看完整动态 →
            </button>
          </div>
          <div className="space-y-1.5">
            {recentEvents.map((ev) => (
              <div key={ev.id} className="flex items-center gap-2 text-xs text-zinc-500">
                <span className="font-mono text-[10.5px] text-zinc-400 shrink-0">
                  {formatDateTime(ev.occurredAt)}
                </span>
                <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] shrink-0">
                  {EVENT_TYPE_LABEL[ev.type] ?? ev.type}
                </span>
                <span className="truncate text-zinc-700 dark:text-zinc-300">{ev.title}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
