import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardCopy,
  Code2,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Github,
  Globe,
  ListTodo,
  Map as MapIcon,
  Pin,
  Play,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  ACCENT_STYLES,
  api,
  copyTextToClipboard,
  formatRelativeTime,
  isSafeHttpUrl,
  STAGE_META,
  type DrawerTab,
  type Project,
} from '../api';

interface Props {
  project: Project;
  platform?: string;
  onSelect: (project: Project, initialTab?: DrawerTab) => void;
  onRefresh: () => void;
  onRemoved: (id: string) => void;
}

export function ProjectCard({ project, platform = 'darwin', onSelect, onRefresh, onRemoved }: Props) {
  const [busy, setBusy] = useState(false);
  const [copyingCtx, setCopyingCtx] = useState(false);
  const [copiedCtx, setCopiedCtx] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const isMac = platform === 'darwin';

  useEffect(() => {
    if (!confirmingRemove) return;
    const timer = setTimeout(() => setConfirmingRemove(false), 3500);
    return () => clearTimeout(timer);
  }, [confirmingRemove]);

  const accent = ACCENT_STYLES[project.accent] ?? ACCENT_STYLES.indigo;
  const stageMeta = STAGE_META[project.stage] ?? STAGE_META.wip;
  const effectiveCmd = project.runCommand || project.detectedRunCommand;
  const isRunning = project.runtime.running || Boolean(project.reportedRuntime?.running);
  const liveUrl = project.runtime.url || project.reportedRuntime?.url || project.previewUrl;
  const safeLiveUrl = isSafeHttpUrl(liveUrl) ? liveUrl : null;
  const safeRepoUrl = isSafeHttpUrl(project.repoUrl) ? project.repoUrl : null;
  const safeDeployUrl = isSafeHttpUrl(project.deployUrl) ? project.deployUrl : null;

  const handleRun = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!effectiveCmd) {
      onSelect(project, 'run');
      return;
    }
    setBusy(true);
    try {
      await api.runProject(project.id);
      onRefresh();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setBusy(true);
    try {
      await api.stopProject(project.id);
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleCopyContext = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (copyingCtx) return;
    setCopyingCtx(true);
    try {
      const { markdown } = await api.getContext(project.id);
      const ok = await copyTextToClipboard(markdown);
      if (ok) {
        setCopiedCtx(true);
        setTimeout(() => setCopiedCtx(false), 1800);
      } else {
        alert('复制失败，请打开项目后在「概览」手动复制');
      }
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setCopyingCtx(false);
    }
  };

  const handleOpen = async (
    target: 'finder' | 'terminal' | 'cursor',
    e: React.MouseEvent,
  ) => {
    e.stopPropagation();
    try {
      await api.openProject(project.id, target);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleTogglePin = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await api.patchProject(project.id, { pinned: !project.pinned });
      onRefresh();
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleRemove = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirmingRemove) {
      setConfirmingRemove(true);
      return;
    }
    setBusy(true);
    try {
      await api.deleteProject(project.id);
      onRemoved(project.id);
    } catch (err) {
      setConfirmingRemove(false);
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={() => onSelect(project, 'overview')}
      className={`group relative flex flex-col rounded-2xl border bg-white dark:bg-zinc-900 overflow-hidden transition-all duration-150 cursor-pointer ${
        project.runtime.running
          ? 'border-emerald-400/70 dark:border-emerald-500/50 shadow-sm shadow-emerald-500/10'
          : project.pathState === 'missing'
            ? 'border-red-300/80 dark:border-red-500/40'
            : project.unreadCount > 0
              ? 'border-indigo-300/80 dark:border-indigo-500/40 hover:border-indigo-400 hover:shadow-md hover:-translate-y-0.5'
              : 'border-zinc-200/90 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 hover:shadow-md hover:-translate-y-0.5'
      }`}
    >
      {/* Visual header (single deduplicated layout) */}
      <div
        className={`relative ${
          project.coverUrl ? 'h-28 border-b border-zinc-100 dark:border-zinc-800/80' : `bg-gradient-to-br ${accent.banner} px-4 pt-4 pb-3`
        } overflow-hidden`}
      >
        {project.coverUrl && (
          <>
            <img
              src={project.coverUrl}
              alt={project.name}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-black/15" />
          </>
        )}

        <div
          className={`flex items-start justify-between gap-2 ${
            project.coverUrl ? 'absolute inset-x-3 top-2.5' : ''
          }`}
        >
          {!project.coverUrl && (
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center text-xl shadow-xs ring-1 ring-black/5 dark:ring-white/10 ${accent.iconBg}`}
            >
              {project.icon}
            </div>
          )}

          <div className={`flex items-center gap-1 flex-wrap justify-end ${project.coverUrl ? 'ml-auto' : ''}`}>
            {isRunning && (
              <span className="inline-flex items-center gap-1 rounded-full bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/40 shadow-xs">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {project.runtime.running ? '运行中' : '外部运行中'}
              </span>
            )}
            {project.unreadCount > 0 && (
              <span
                title={`自上次查看后有 ${project.unreadCount} 条新变动`}
                className="inline-flex items-center rounded-full bg-indigo-600 text-white px-2 py-0.5 text-[10px] font-medium shadow-xs"
              >
                +{project.unreadCount} 新变动
              </span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                project.coverUrl ? 'bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md shadow-xs ' : ''
              }${stageMeta.pill}`}
            >
              {stageMeta.label}
            </span>
            <button
              onClick={handleTogglePin}
              title={project.pinned ? '取消置顶' : '置顶'}
              className={`p-1 rounded-lg transition cursor-pointer ${
                project.pinned
                  ? 'text-amber-500 bg-white/90 dark:bg-zinc-900/90 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-300 bg-white/70 dark:bg-zinc-900/70 opacity-0 group-hover:opacity-100 hover:bg-white dark:hover:bg-zinc-900'
              }`}
            >
              <Pin className="w-3 h-3" />
            </button>
            <button
              onClick={handleRemove}
              disabled={busy}
              title={confirmingRemove ? '再次点击确认移除（不删本地文件）' : '从展架移除'}
              className={`rounded-lg transition cursor-pointer disabled:opacity-40 ${
                confirmingRemove
                  ? 'px-1.5 py-0.5 text-[10px] font-medium bg-red-600 text-white shadow-xs opacity-100'
                  : 'p-1 text-zinc-500 dark:text-zinc-300 bg-white/70 dark:bg-zinc-900/70 opacity-0 group-hover:opacity-100 hover:bg-red-500 hover:text-white'
              }`}
            >
              {confirmingRemove ? (busy ? '移除中…' : '确认移除') : <Trash2 className="w-3 h-3" />}
            </button>
          </div>
        </div>

        {project.coverUrl && (
          <div className="absolute bottom-2.5 left-3 w-8 h-8 rounded-lg flex items-center justify-center text-base bg-white/90 dark:bg-zinc-900/90 backdrop-blur-sm shadow-sm ring-1 ring-black/10 dark:ring-white/15">
            {project.icon}
          </div>
        )}
      </div>

      {/* Body: Memory-first hierarchy */}
      <div className="px-4 pt-3 pb-3.5 flex-1 flex flex-col gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-[15px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            {project.name}
          </h3>
          {project.pathState === 'missing' && (
            <span className="inline-flex items-center gap-1 rounded bg-red-500/12 px-1.5 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400 shrink-0">
              <AlertTriangle className="w-3 h-3" />
              路径失效
            </span>
          )}
          {project.stalled && project.pathState === 'ok' && (
            <span className="rounded bg-zinc-500/12 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:text-zinc-400 shrink-0">
              停滞
            </span>
          )}
        </div>

        <p className="text-xs text-zinc-600 dark:text-zinc-400 line-clamp-2 leading-relaxed min-h-[2.25rem]">
          {project.projectMap?.overview ||
            project.summary || <span className="text-zinc-400">打开后点击「生成 Runbook」自动提炼说明</span>}
        </p>

        {/* Project Map glanceable progress strip */}
        {project.projectMap?.exists && (
          <div className="rounded-xl border border-indigo-200/70 dark:border-indigo-500/25 bg-indigo-50/60 dark:bg-indigo-500/[0.08] px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="inline-flex items-center gap-1 font-medium text-indigo-800 dark:text-indigo-200 min-w-0">
                <MapIcon className="w-3 h-3 text-indigo-500 shrink-0" />
                <span className="truncate">
                  {project.projectMap.counts.total > 0
                    ? `模块 ${project.projectMap.counts.done}/${project.projectMap.counts.total}`
                    : '项目地图'}
                </span>
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {project.projectMap.counts.blocked > 0 && (
                  <span className="rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 px-1.5 py-0.2 font-medium">
                    {project.projectMap.counts.blocked} 卡点
                  </span>
                )}
                {project.projectMap.progress !== null && (
                  <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                    {project.projectMap.progress}%
                  </span>
                )}
              </div>
            </div>
            {project.projectMap.progress !== null && (
              <div className="h-1.5 w-full rounded-full bg-indigo-200/60 dark:bg-indigo-950/80 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    project.projectMap.counts.blocked > 0
                      ? 'bg-rose-500'
                      : project.projectMap.progress >= 100
                        ? 'bg-emerald-500'
                        : 'bg-indigo-500'
                  }`}
                  style={{ width: `${Math.max(0, Math.min(100, project.projectMap.progress))}%` }}
                />
              </div>
            )}
            {project.projectMap.focus && (
              <div className="text-[11px] text-indigo-900/90 dark:text-indigo-100/90 truncate">
                <span className="text-indigo-600/80 dark:text-indigo-300/80 mr-1">聚焦：</span>
                {project.projectMap.focus}
              </div>
            )}
          </div>
        )}

        {/* Pinned progress (where did I leave off?) */}
        {project.pinnedProgress && (
          <div className="rounded-lg border border-blue-200/70 dark:border-blue-500/25 bg-blue-50/70 dark:bg-blue-500/10 px-2.5 py-1.5 text-[11px] text-blue-800 dark:text-blue-200 line-clamp-2">
            <span className="font-semibold mr-1">做到哪：</span>
            {project.pinnedProgress}
          </div>
        )}

        {/* Perception signals line */}
        <div className="mt-auto pt-1 space-y-1.5">
          {project.latestCommit && (
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 min-w-0">
              <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                {project.latestCommit.hash.slice(0, 7)}
              </span>
              <span className="truncate">{project.latestCommit.subject}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <div className="flex items-center gap-2 min-w-0">
              {project.currentBranch && (
                <span className="inline-flex items-center gap-1 font-mono text-[10px] truncate max-w-[110px]">
                  <GitBranch className="w-3 h-3 shrink-0" />
                  <span className="truncate">{project.currentBranch}</span>
                </span>
              )}
              {project.dirtyCount > 0 && (
                <span className="rounded bg-amber-500/12 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 text-[10px] shrink-0">
                  {project.dirtyCount} 未提交
                </span>
              )}
              {project.pendingChecklistCount > 0 && (
                <span
                  title="前置待办清单中有未完成项"
                  className="inline-flex items-center gap-0.5 rounded bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.5 text-[10px] shrink-0"
                >
                  <ListTodo className="w-2.5 h-2.5" />
                  {project.pendingChecklistCount}
                </span>
              )}
            </div>
            <span className="shrink-0">{formatRelativeTime(project.lastActiveAt)}</span>
          </div>
        </div>
      </div>

      {/* Action Bar: AI Context loop first, Run/Open right next to it */}
      <div className="px-3.5 py-2.5 border-t border-zinc-100 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/60 flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={handleCopyContext}
            disabled={copyingCtx}
            title="复制包含定位、当前进展、告警项与 Runbook 的 AI 上下文"
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-700 dark:hover:bg-white text-white dark:text-zinc-900 px-2.5 py-1.5 text-[11px] font-medium transition disabled:opacity-50 cursor-pointer shrink-0"
          >
            {copiedCtx ? (
              <>
                <Check className="w-3 h-3 text-emerald-400 dark:text-emerald-600" />
                已复制
              </>
            ) : (
              <>
                <ClipboardCopy className="w-3 h-3" />
                {copyingCtx ? '生成中…' : '复制上下文'}
              </>
            )}
          </button>

          {project.runtime.running ? (
            <>
              {safeLiveUrl && (
                <a
                  href={safeLiveUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2 py-1.5 text-[11px] font-medium text-white transition shrink-0"
                >
                  <ExternalLink className="w-3 h-3" />
                  打开
                </a>
              )}
              <button
                onClick={handleStop}
                disabled={busy}
                title="停止运行"
                className="p-1.5 rounded-lg bg-red-500/12 hover:bg-red-500/20 text-red-600 dark:text-red-400 transition cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            </>
          ) : project.reportedRuntime?.running && safeLiveUrl ? (
            <a
              href={safeLiveUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2 py-1.5 text-[11px] font-medium text-white transition shrink-0"
            >
              <ExternalLink className="w-3 h-3" />
              打开
            </a>
          ) : effectiveCmd ? (
            <button
              onClick={handleRun}
              disabled={busy || project.pathState === 'missing'}
              title={`启动：${effectiveCmd}`}
              className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 transition disabled:opacity-35 cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" />
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {safeRepoUrl && (
            <a
              href={safeRepoUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="打开仓库"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition"
            >
              <Github className="w-3.5 h-3.5" />
            </a>
          )}
          {safeDeployUrl && (
            <a
              href={safeDeployUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="打开线上地址"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition"
            >
              <Globe className="w-3.5 h-3.5" />
            </a>
          )}
          {isMac && (
            <>
              <button
                onClick={(e) => handleOpen('finder', e)}
                disabled={project.pathState === 'missing'}
                title="在 Finder 中打开"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={(e) => handleOpen('terminal', e)}
                disabled={project.pathState === 'missing'}
                title="在终端中打开"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={(e) => handleOpen('cursor', e)}
                disabled={project.pathState === 'missing'}
                title="在 Cursor 中打开"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
