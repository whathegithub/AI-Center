import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  ExternalLink,
  FolderOpen,
  Github,
  Globe,
  LayoutDashboard,
  Pin,
  Play,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  ACCENT_STYLES,
  api,
  formatRelativeTime,
  STAGE_META,
  type Project,
} from '../api';

interface Props {
  project: Project;
  onSelect: (
    project: Project,
    initialTab?: 'board' | 'readme' | 'run' | 'notes' | 'activity',
  ) => void;
  onRefresh: () => void;
  onRemoved: (id: string) => void;
}

export function ProjectCard({ project, onSelect, onRefresh, onRemoved }: Props) {
  const [busy, setBusy] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  useEffect(() => {
    if (!confirmingRemove) return;
    const timer = setTimeout(() => setConfirmingRemove(false), 3500);
    return () => clearTimeout(timer);
  }, [confirmingRemove]);
  const accent = ACCENT_STYLES[project.accent] ?? ACCENT_STYLES.indigo;
  const stageMeta = STAGE_META[project.stage] ?? STAGE_META.wip;
  const effectiveCmd = project.runCommand || project.detectedRunCommand;
  const liveUrl = project.runtime.url || project.previewUrl;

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
    await api.patchProject(project.id, { pinned: !project.pinned });
    onRefresh();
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
      onClick={() => onSelect(project, 'board')}
      className={`group relative flex flex-col rounded-2xl border bg-white dark:bg-zinc-900 overflow-hidden transition-all duration-150 cursor-pointer ${
        project.runtime.running
          ? 'border-emerald-400/70 dark:border-emerald-500/50 shadow-sm shadow-emerald-500/10'
          : 'border-zinc-200/90 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 hover:shadow-md hover:-translate-y-0.5'
      }`}
    >
      {/* Visual header: Cover image or gradient banner */}
      {project.coverUrl ? (
        <div>
          <div className="relative h-32 w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800 border-b border-zinc-100 dark:border-zinc-800/80">
            <img
              src={project.coverUrl}
              alt={project.name}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/15" />

            {/* Emoji badge bottom-left */}
            <div className="absolute bottom-2.5 left-3.5 w-9 h-9 rounded-xl flex items-center justify-center text-lg bg-white/90 dark:bg-zinc-900/90 backdrop-blur-sm shadow-sm ring-1 ring-black/10 dark:ring-white/15">
              {project.icon}
            </div>

            {/* Stage / running pills + pin top-right */}
            <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 flex-wrap justify-end">
              {project.runtime.running && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 dark:bg-zinc-900/90 backdrop-blur-md px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/40 shadow-xs">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  运行中
                </span>
              )}
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium bg-white/85 dark:bg-zinc-900/85 backdrop-blur-md shadow-xs ${stageMeta.pill}`}
              >
                {stageMeta.label}
              </span>
              <button
                onClick={handleTogglePin}
                title={project.pinned ? '取消置顶' : '置顶'}
                className={`p-1 rounded-lg backdrop-blur-md transition cursor-pointer ${
                  project.pinned
                    ? 'text-amber-500 bg-white/90 dark:bg-zinc-900/90 shadow-xs'
                    : 'text-zinc-700 dark:text-zinc-200 bg-white/75 dark:bg-zinc-900/75 opacity-0 group-hover:opacity-100 hover:bg-white dark:hover:bg-zinc-900'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleRemove}
                disabled={busy}
                title={confirmingRemove ? '再次点击确认移除（不删本地文件）' : '从展架移除'}
                className={`rounded-lg backdrop-blur-md transition cursor-pointer disabled:opacity-40 ${
                  confirmingRemove
                    ? 'px-2 py-0.5 text-[11px] font-medium bg-red-600 text-white shadow-xs opacity-100'
                    : 'p-1 text-zinc-700 dark:text-zinc-200 bg-white/75 dark:bg-zinc-900/75 opacity-0 group-hover:opacity-100 hover:bg-red-500 hover:text-white'
                }`}
              >
                {confirmingRemove ? (busy ? '移除中…' : '确认移除') : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="px-5 pt-3.5 pb-1.5">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {project.name}
              </h2>
              {project.pathState === 'missing' && (
                <span
                  title="目录已移动或删除"
                  className="inline-flex items-center gap-1 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400 shrink-0"
                >
                  <AlertTriangle className="w-3 h-3" />
                  路径失效
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className={`bg-gradient-to-br ${accent.banner} px-5 pt-5 pb-3`}>
          <div className="flex items-start justify-between gap-3">
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center text-2xl shadow-xs ring-1 ring-black/5 dark:ring-white/10 ${accent.iconBg}`}
            >
              {project.icon}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              {project.runtime.running && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 ring-1 ring-emerald-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  运行中
                </span>
              )}
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${stageMeta.pill}`}>
                {stageMeta.label}
              </span>
              <button
                onClick={handleTogglePin}
                title={project.pinned ? '取消置顶' : '置顶'}
                className={`p-1 rounded-lg transition cursor-pointer ${
                  project.pinned
                    ? 'text-amber-500 bg-amber-500/10'
                    : 'text-zinc-400 opacity-0 group-hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={handleRemove}
                disabled={busy}
                title={confirmingRemove ? '再次点击确认移除（不删本地文件）' : '从展架移除'}
                className={`rounded-lg transition cursor-pointer disabled:opacity-40 ${
                  confirmingRemove
                    ? 'px-2 py-0.5 text-[11px] font-medium bg-red-600 text-white shadow-xs opacity-100'
                    : 'p-1 text-zinc-400 opacity-0 group-hover:opacity-100 hover:bg-red-500/15 hover:text-red-600 dark:hover:text-red-400'
                }`}
              >
                {confirmingRemove ? (busy ? '移除中…' : '确认移除') : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="mt-3.5">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {project.name}
              </h2>
              {project.pathState === 'missing' && (
                <span
                  title="目录已移动或删除"
                  className="inline-flex items-center gap-1 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400 shrink-0"
                >
                  <AlertTriangle className="w-3 h-3" />
                  路径失效
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Body */}
      <div className="px-5 pb-4 flex-1 flex flex-col justify-between gap-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-400 line-clamp-2 min-h-[2.5rem] leading-relaxed">
          {project.summary || <span className="text-zinc-400 dark:text-zinc-500">点击补充一句话说明…</span>}
        </p>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            {project.stack.slice(0, 3).map((s) => (
              <span
                key={s}
                className="rounded-md bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-600 dark:text-zinc-400"
              >
                {s}
              </span>
            ))}
          </div>
          <span className="text-[11px] text-zinc-400 shrink-0">
            {formatRelativeTime(project.lastActiveAt)}
          </span>
        </div>
      </div>

      {/* Tactile Launcher Bar */}
      <div className="px-4 py-3 border-t border-zinc-100 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/60 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {project.runtime.running ? (
            <>
              {liveUrl && (
                <a
                  href={liveUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white transition"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  打开网页
                </a>
              )}
              <button
                onClick={handleStop}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 px-2.5 py-1.5 text-xs font-medium transition cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                停止
              </button>
            </>
          ) : (
            <button
              onClick={handleRun}
              disabled={busy || project.pathState === 'missing'}
              title={effectiveCmd ? `运行：${effectiveCmd}` : '点击配置启动命令'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-700 dark:hover:bg-white text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium transition disabled:opacity-40 cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" />
              {effectiveCmd ? '启动' : '配置启动'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-0.5">
          {project.repoUrl && (
            <a
              href={project.repoUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="打开 GitHub 仓库"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition"
            >
              <Github className="w-4 h-4" />
            </a>
          )}
          {project.deployUrl && (
            <a
              href={project.deployUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="打开线上地址"
              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition"
            >
              <Globe className="w-4 h-4" />
            </a>
          )}
          {(project.repoUrl || project.deployUrl) && (
            <span className="mx-0.5 h-3.5 w-px bg-zinc-200 dark:bg-zinc-800" />
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onSelect(project, 'board');
            }}
            title="打开配置看板"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition cursor-pointer"
          >
            <LayoutDashboard className="w-4 h-4" />
          </button>
          <button
            onClick={(e) => handleOpen('finder', e)}
            disabled={project.pathState === 'missing'}
            title="在 Finder 中打开"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={(e) => handleOpen('terminal', e)}
            disabled={project.pathState === 'missing'}
            title="在终端中打开"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
          >
            <Terminal className="w-4 h-4" />
          </button>
          <button
            onClick={(e) => handleOpen('cursor', e)}
            disabled={project.pathState === 'missing'}
            title="在 Cursor 中打开"
            className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition disabled:opacity-30 cursor-pointer"
          >
            <Code2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
