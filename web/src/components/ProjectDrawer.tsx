import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  Camera,
  Check,
  ClipboardCopy,
  Clock,
  Code2,
  Copy,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Github,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Loader2,
  NotebookPen,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ACCENT_STYLES,
  api,
  copyTextToClipboard,
  EVENT_TYPE_LABEL,
  formatDateTime,
  ICON_CHOICES,
  isSafeHttpUrl,
  STAGE_META,
  type ConfigBoardPayload,
  type Dossier,
  type DrawerTab,
  type LogLine,
  type ProjectInspect,
  type ProjectStage,
} from '../api';
import { ConfigBoard } from './ConfigBoard';
import { MarkdownView } from './MarkdownView';
import { OverviewTab } from './OverviewTab';
import { UnifiedNotesTab } from './UnifiedNotesTab';

interface Props {
  projectId: string;
  initialTab: DrawerTab;
  platform?: string;
  refreshTick: number;
  logTick: number;
  onClose: () => void;
  onChanged: () => void;
  onRemoved: (id: string) => void;
}

export function ProjectDrawer({
  projectId,
  initialTab,
  platform = 'darwin',
  refreshTick,
  logTick,
  onClose,
  onChanged,
  onRemoved,
}: Props) {
  const isMac = platform === 'darwin';

  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [detailsView, setDetailsView] = useState<'readme' | 'board'>('readme');
  const [dossier, setDossier] = useState<Dossier | null>(null);
  const [board, setBoard] = useState<ConfigBoardPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [readme, setReadme] = useState<{ file: string; content: string } | null>(null);
  const [readmeLoadedFor, setReadmeLoadedFor] = useState<string | null>(null);
  const [inspectData, setInspectData] = useState<ProjectInspect | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [logs, setLogs] = useState<LogLine[]>([]);

  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedHeaderCtx, setCopiedHeaderCtx] = useState(false);
  const [pickingVisual, setPickingVisual] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // Dirty-protected run config & links drafts
  const [cmdDraft, setCmdDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const runConfigDirtyRef = useRef(false);
  const [cmdSaved, setCmdSaved] = useState(false);
  const [busyRun, setBusyRun] = useState(false);

  const [repoUrlDraft, setRepoUrlDraft] = useState('');
  const [deployUrlDraft, setDeployUrlDraft] = useState('');
  const linksDirtyRef = useRef(false);
  const [linksSaved, setLinksSaved] = useState(false);

  // Custom quick commands
  const [addingCmd, setAddingCmd] = useState(false);
  const [newCmdLabel, setNewCmdLabel] = useState('');
  const [newCmdValue, setNewCmdValue] = useState('');

  // Cover controls
  const [busyCover, setBusyCover] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Path repoint
  const [repointing, setRepointing] = useState(false);
  const [pathDraft, setPathDraft] = useState('');

  const logEndRef = useRef<HTMLDivElement>(null);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, projectId]);

  useEffect(() => {
    setActionError(null);
    setCoverError(null);
    setConfirmingDelete(false);
    setRepointing(false);
    setBoard(null);
    setInspectData(null);
    setReadme(null);
    setReadmeLoadedFor(null);
    runConfigDirtyRef.current = false;
    linksDirtyRef.current = false;
  }, [projectId]);

  const showError = (msg: string) => {
    setActionError(msg);
    setTimeout(() => {
      setActionError((prev) => (prev === msg ? null : prev));
    }, 5000);
  };

  const loadDossier = async () => {
    const seq = ++reqSeqRef.current;
    try {
      setLoadError(null);
      const data = await api.getDossier(projectId);
      if (reqSeqRef.current !== seq) return;
      setDossier(data);
      if (!runConfigDirtyRef.current) {
        setCmdDraft(data.project.runCommand ?? data.project.detectedRunCommand ?? '');
        setUrlDraft(data.project.previewUrl ?? '');
      }
      if (!linksDirtyRef.current) {
        setRepoUrlDraft(data.project.repoUrl ?? '');
        setDeployUrlDraft(data.project.deployUrl ?? '');
      }
      if (data.project.unreadCount > 0) {
        void api.markProjectSeen(projectId).catch(() => {});
      }
    } catch (err) {
      if (reqSeqRef.current !== seq) return;
      setLoadError((err as Error).message);
    }
  };

  const loadBoard = async () => {
    try {
      const data = await api.getConfigBoard(projectId);
      setBoard(data);
    } catch {
      // non-fatal for overview alerts
    }
  };

  const loadInspect = async () => {
    setInspecting(true);
    try {
      const data = await api.inspectProject(projectId);
      setInspectData(data);
      if (!linksDirtyRef.current && data.detectedRepoUrl) {
        setRepoUrlDraft((prev) => prev || data.detectedRepoUrl || '');
      }
    } catch {
      // ignore
    } finally {
      setInspecting(false);
    }
  };

  const loadReadme = async () => {
    try {
      const res = await api.getReadme(projectId);
      setReadme(res.readme);
      setReadmeLoadedFor(projectId);
    } catch {
      setReadmeLoadedFor(projectId);
    }
  };

  const loadLogs = async () => {
    try {
      const res = await api.getLogs(projectId);
      setLogs(res.logs);
    } catch {
      // ignore
    }
  };

  const refreshAll = async () => {
    await Promise.all([
      loadDossier(),
      loadBoard(),
      ...(tab === 'run' ? [loadInspect(), loadLogs()] : []),
    ]);
    onChanged();
  };

  // Load dossier + config board (for alerts & unified notes/checklist)
  useEffect(() => {
    void loadDossier();
    void loadBoard();
  }, [projectId, refreshTick]);

  // Lazy-load heavy endpoints only for active tab
  useEffect(() => {
    if (tab === 'run') {
      void loadInspect();
      void loadLogs();
    } else if (tab === 'details' && detailsView === 'readme' && readmeLoadedFor !== projectId) {
      void loadReadme();
    }
  }, [tab, detailsView, projectId]);

  useEffect(() => {
    if (tab === 'run') {
      void loadLogs();
    }
  }, [projectId, logTick, tab]);

  useEffect(() => {
    if (tab === 'run') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs.length, tab]);

  if (!dossier) {
    return (
      <div
        className="fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-xs"
        onClick={onClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-3xl bg-white dark:bg-zinc-900 h-full p-8 text-sm text-zinc-500 flex flex-col gap-3"
        >
          {loadError ? (
            <>
              <div className="text-red-600">加载失败：{loadError}</div>
              <button
                onClick={() => void loadDossier()}
                className="self-start rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 text-xs cursor-pointer"
              >
                重试
              </button>
            </>
          ) : (
            <div>加载项目记忆中…</div>
          )}
        </div>
      </div>
    );
  }

  const { project, workSessions, notes } = dossier;
  const accent = ACCENT_STYLES[project.accent] ?? ACCENT_STYLES.indigo;
  const liveUrl = project.runtime.url || project.previewUrl;
  const safeLiveUrl = isSafeHttpUrl(liveUrl) ? liveUrl : null;
  const safeRepoUrl = isSafeHttpUrl(project.repoUrl) ? project.repoUrl : null;
  const safeDeployUrl = isSafeHttpUrl(project.deployUrl) ? project.deployUrl : null;
  const pendingTodoCount = board?.manual.items.filter((i) => !i.done).length ?? 0;
  const totalNotesBadge = notes.length + (board?.manual.items.length ?? 0);

  const updateProject = async (patch: Record<string, unknown>) => {
    try {
      await api.patchProject(project.id, patch);
      await loadDossier();
      onChanged();
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const handleOpenExternal = async (target: 'finder' | 'terminal' | 'cursor') => {
    try {
      await api.openProject(project.id, target);
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const handleCopyPath = async () => {
    const ok = await copyTextToClipboard(project.path);
    if (ok) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    }
  };

  const handleCopyHeaderContext = async () => {
    try {
      const { markdown } = await api.getContext(project.id);
      const ok = await copyTextToClipboard(markdown);
      if (ok) {
        setCopiedHeaderCtx(true);
        setTimeout(() => setCopiedHeaderCtx(false), 1800);
      } else {
        showError('复制到剪贴板失败');
      }
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const handleRun = async (overrideCmd?: string) => {
    setBusyRun(true);
    try {
      const cmd =
        overrideCmd ||
        cmdDraft.trim() ||
        project.runCommand ||
        project.detectedRunCommand ||
        undefined;
      await api.runProject(project.id, cmd);
      setTab('run');
      await loadDossier();
      await loadLogs();
      onChanged();
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setBusyRun(false);
    }
  };

  const handleStop = async () => {
    setBusyRun(true);
    try {
      await api.stopProject(project.id);
      await loadDossier();
      await loadLogs();
      onChanged();
    } catch (err) {
      showError((err as Error).message);
    } finally {
      setBusyRun(false);
    }
  };

  const handleSaveRunConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.patchProject(project.id, {
        runCommand: cmdDraft.trim() || null,
        previewUrl: urlDraft.trim() || null,
      });
      runConfigDirtyRef.current = false;
      await loadDossier();
      onChanged();
      setCmdSaved(true);
      setTimeout(() => setCmdSaved(false), 1500);
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const handleSaveLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.patchProject(project.id, {
        repoUrl: repoUrlDraft.trim() || null,
        deployUrl: deployUrlDraft.trim() || null,
      });
      linksDirtyRef.current = false;
      await loadDossier();
      onChanged();
      setLinksSaved(true);
      setTimeout(() => setLinksSaved(false), 1500);
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const handleAddCustomCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newCmdLabel.trim();
    const command = newCmdValue.trim();
    if (!label || !command) return;
    await updateProject({ commands: [...(project.commands ?? []), { label, command }] });
    setNewCmdLabel('');
    setNewCmdValue('');
    setAddingCmd(false);
  };

  const handleRemoveCustomCommand = async (index: number) => {
    await updateProject({ commands: (project.commands ?? []).filter((_, i) => i !== index) });
  };

  const uploadCoverFile = async (file: File) => {
    setCoverError(null);
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.type)) {
      setCoverError('仅支持 PNG、JPEG、WebP 格式图片');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setCoverError('封面图片大小不能超过 5MB');
      return;
    }
    setBusyCover(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('读取图片失败'));
        reader.readAsDataURL(file);
      });
      await api.uploadCover(project.id, dataUrl);
      await loadDossier();
      onChanged();
    } catch (err) {
      setCoverError((err as Error).message);
    } finally {
      setBusyCover(false);
    }
  };

  const handlePasteCover = (e: React.ClipboardEvent) => {
    if (tab !== 'run') return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void uploadCoverFile(file);
          return;
        }
      }
    }
  };

  const handleDelete = async () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      setTimeout(() => setConfirmingDelete(false), 3500);
      return;
    }
    try {
      await api.deleteProject(project.id);
      onRemoved(project.id);
      onClose();
    } catch (err) {
      showError((err as Error).message);
    }
  };

  const customCommandSet = new Set((project.commands ?? []).map((c) => c.command.trim()));
  const detectedQuickCommands = (inspectData?.detectedCommands ?? []).filter(
    (c) => !customCommandSet.has(c.command.trim()),
  );

  const drawerWidth = tab === 'details' && detailsView === 'board' ? 'max-w-4xl' : 'max-w-3xl';

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/35 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onPaste={handlePasteCover}
        className={`w-full ${drawerWidth} bg-white dark:bg-zinc-900 h-full shadow-2xl border-l border-zinc-200 dark:border-zinc-800 flex flex-col overflow-hidden transition-[max-width] duration-200`}
      >
        {/* Header */}
        <div className={`bg-gradient-to-br ${accent.banner} px-6 pt-5 pb-4 border-b border-zinc-200/70 dark:border-zinc-800`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3.5 min-w-0">
              <button
                onClick={() => setPickingVisual((v) => !v)}
                title="点击更换图标与配色"
                className={`w-11 h-11 rounded-2xl flex items-center justify-center text-2xl shrink-0 ring-1 ring-black/5 dark:ring-white/10 hover:scale-105 transition cursor-pointer ${accent.iconBg}`}
              >
                {project.icon}
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100 truncate">
                    {project.name}
                  </h2>
                  {project.currentBranch && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-black/5 dark:bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300">
                      <GitBranch className="w-3 h-3" />
                      {project.currentBranch}
                    </span>
                  )}
                  {project.dirtyCount > 0 && (
                    <span className="rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 text-[10.5px]">
                      {project.dirtyCount} 未提交
                    </span>
                  )}
                </div>
                <button
                  onClick={() => void handleCopyPath()}
                  title="点击复制路径"
                  className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 max-w-full cursor-pointer"
                >
                  <span className="truncate">{project.path}</span>
                  {copiedPath ? <Check className="w-3 h-3 text-emerald-500 shrink-0" /> : <Copy className="w-3 h-3 shrink-0" />}
                </button>
              </div>
            </div>

            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {pickingVisual && (
            <div className="mt-3 rounded-xl bg-white/90 dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-700 p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                {ICON_CHOICES.map((ic) => (
                  <button
                    key={ic}
                    onClick={() => void updateProject({ icon: ic })}
                    className={`w-8 h-8 rounded-lg text-lg flex items-center justify-center hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer ${
                      project.icon === ic ? 'ring-2 ring-zinc-900 dark:ring-zinc-100' : ''
                    }`}
                  >
                    {ic}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {Object.entries(ACCENT_STYLES).map(([key, st]) => (
                  <button
                    key={key}
                    onClick={() => void updateProject({ accent: key })}
                    className={`w-5 h-5 rounded-full ${st.dot} cursor-pointer ${
                      project.accent === key
                        ? 'ring-2 ring-offset-2 ring-zinc-900 dark:ring-zinc-100 dark:ring-offset-zinc-900'
                        : ''
                    }`}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Stage switcher + AI Context Loop & Actions */}
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {(Object.keys(STAGE_META) as ProjectStage[]).map((st) => (
                <button
                  key={st}
                  onClick={() => void updateProject({ stage: st })}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    project.stage === st
                      ? STAGE_META[st].pill
                      : 'text-zinc-500 hover:bg-black/5 dark:hover:bg-white/10'
                  }`}
                >
                  {STAGE_META[st].label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => void handleCopyHeaderContext()}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                {copiedHeaderCtx ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
                {copiedHeaderCtx ? '已复制上下文' : '复制 AI 上下文'}
              </button>

              {project.runtime.running ? (
                <>
                  {safeLiveUrl && (
                    <a
                      href={safeLiveUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1.5 text-xs font-medium text-white"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      打开网页
                    </a>
                  )}
                  <button
                    onClick={() => void handleStop()}
                    disabled={busyRun}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-400 px-2.5 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                </>
              ) : (
                <button
                  onClick={() => void handleRun()}
                  disabled={busyRun || project.pathState === 'missing'}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-2.5 py-1.5 text-xs font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" />
                  启动
                </button>
              )}

              {safeRepoUrl && (
                <a
                  href={safeRepoUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="打开仓库"
                  className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
                >
                  <Github className="w-3.5 h-3.5" />
                </a>
              )}
              {safeDeployUrl && (
                <a
                  href={safeDeployUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="打开线上地址"
                  className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
                >
                  <Globe className="w-3.5 h-3.5" />
                </a>
              )}
              {isMac && (
                <>
                  <button
                    onClick={() => void handleOpenExternal('finder')}
                    title="在 Finder 打开"
                    className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => void handleOpenExternal('terminal')}
                    title="在终端打开"
                    className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => void handleOpenExternal('cursor')}
                    title="在 Cursor 打开"
                    className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 cursor-pointer"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {actionError && (
            <div className="mt-2.5 rounded-lg bg-red-500/12 border border-red-500/30 px-3 py-1.5 text-xs text-red-700 dark:text-red-300">
              {actionError}
            </div>
          )}
        </div>

        {/* Drawer Tabs (Memory-first hierarchy) */}
        <div className="px-6 flex items-center gap-1 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/30 overflow-x-auto">
          {(
            [
              { id: 'overview', label: '概览 · Runbook', icon: Sparkles },
              {
                id: 'notes',
                label: pendingTodoCount > 0 ? `笔记与待办 (${totalNotesBadge} · ${pendingTodoCount}待)` : `笔记与待办 (${totalNotesBadge})`,
                icon: NotebookPen,
              },
              { id: 'activity', label: '动态', icon: Clock },
              { id: 'run', label: project.runtime.running ? '运行中 ●' : '运行', icon: Terminal },
              { id: 'details', label: '文档与环境', icon: BookOpen },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition whitespace-nowrap cursor-pointer ${
                  tab === t.id
                    ? 'border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100'
                    : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {tab === 'overview' && (
            <OverviewTab
              dossier={dossier}
              board={board}
              onRefreshAll={refreshAll}
              onSwitchTab={(t) => {
                setTab(t);
                if (t === 'details') setDetailsView('board');
              }}
              onRunCommand={(cmd) => handleRun(cmd)}
              onApplyRunCommand={async (cmd) => {
                await updateProject({ runCommand: cmd });
              }}
              onError={showError}
            />
          )}

          {tab === 'notes' && (
            <UnifiedNotesTab
              projectId={project.id}
              notes={notes}
              board={board}
              onRefreshAll={refreshAll}
              onBoardUpdated={(next) => {
                setBoard(next);
                onChanged();
              }}
              onError={showError}
            />
          )}

          {tab === 'activity' && (
            <div className="space-y-4">
              {workSessions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-8 text-center text-sm text-zinc-400">
                  暂无变动记录
                </div>
              ) : (
                workSessions.map((s) => (
                  <div
                    key={s.id}
                    className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-3.5 space-y-2"
                  >
                    <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      {s.summary}
                    </div>
                    <div className="space-y-1">
                      {s.events.slice(0, 12).map((ev) => (
                        <div key={ev.id} className="flex items-center gap-2 text-xs text-zinc-500">
                          <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                            {formatDateTime(ev.occurredAt)}
                          </span>
                          <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] shrink-0">
                            {EVENT_TYPE_LABEL[ev.type] ?? ev.type}
                          </span>
                          <span className="truncate text-zinc-700 dark:text-zinc-300">{ev.title}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}

              {/* Maintenance footer */}
              <div className="border-t border-zinc-100 dark:border-zinc-800 pt-4 space-y-3">
                {repointing && (
                  <div className="flex gap-2">
                    <input
                      value={pathDraft}
                      onChange={(e) => setPathDraft(e.target.value)}
                      className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 font-mono text-xs"
                    />
                    <button
                      onClick={async () => {
                        await updateProject({ path: pathDraft.trim() });
                        setRepointing(false);
                      }}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1 text-xs cursor-pointer"
                    >
                      保存路径
                    </button>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setPathDraft(project.path);
                        setRepointing((v) => !v);
                      }}
                      className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1.5 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      重新指向目录
                    </button>
                    <button
                      onClick={() =>
                        void updateProject({
                          status: project.status === 'archived' ? 'active' : 'archived',
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1.5 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      <Archive className="w-3.5 h-3.5" />
                      {project.status === 'archived' ? '取消归档' : '归档隐藏'}
                    </button>
                  </div>
                  <button
                    onClick={() => void handleDelete()}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 transition cursor-pointer ${
                      confirmingDelete
                        ? 'bg-red-600 text-white font-medium'
                        : 'text-red-600 hover:bg-red-500/10'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {confirmingDelete ? '再次点击确认移除' : '从展架移除'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'run' && (
            <div className="space-y-4">
              {project.reportedRuntime?.running && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/75 dark:bg-emerald-500/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      <Radio className="w-3.5 h-3.5 animate-pulse" />
                      外部服务已主动上报运行中
                    </div>
                    {project.reportedRuntime.command && (
                      <div className="font-mono text-[11px] text-zinc-500">{project.reportedRuntime.command}</div>
                    )}
                  </div>
                  {project.reportedRuntime.url && isSafeHttpUrl(project.reportedRuntime.url) && (
                    <a
                      href={project.reportedRuntime.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1 text-xs font-medium"
                    >
                      <ExternalLink className="w-3 h-3" />
                      {project.reportedRuntime.url}
                    </a>
                  )}
                </div>
              )}

              {inspectData && inspectData.externalPorts.length > 0 && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/80 dark:bg-emerald-500/10 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      <Radio className="w-3.5 h-3.5 animate-pulse" />
                      外部运行检测 · 发现 {inspectData.externalPorts.length} 个本地监听端口
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadInspect()}
                      disabled={inspecting}
                      className="p-1 rounded-md text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${inspecting ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {inspectData.externalPorts.map((p) => (
                      <a
                        key={`${p.pid}-${p.port}`}
                        href={isSafeHttpUrl(p.url) ? p.url : `http://127.0.0.1:${p.port}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-emerald-300/70 dark:border-emerald-500/40 px-2.5 py-1 text-xs font-mono text-emerald-700 dark:text-emerald-300"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>http://127.0.0.1:{p.port}</span>
                        <span className="text-[10px] text-zinc-400 font-sans">
                          {p.command} · PID {p.pid}
                        </span>
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Quick Commands */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    快捷命令
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void loadInspect()}
                      disabled={inspecting}
                      className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${inspecting ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddingCmd((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      自定义命令
                    </button>
                  </div>
                </div>

                {addingCmd && (
                  <form onSubmit={(e) => void handleAddCustomCommand(e)} className="flex flex-wrap sm:flex-nowrap gap-2">
                    <input
                      value={newCmdLabel}
                      onChange={(e) => setNewCmdLabel(e.target.value)}
                      placeholder="名称（如：测试）"
                      className="w-28 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={newCmdValue}
                      onChange={(e) => setNewCmdValue(e.target.value)}
                      placeholder="命令（如：npm test）"
                      className="flex-1 min-w-0 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium cursor-pointer"
                    >
                      添加
                    </button>
                  </form>
                )}

                <div className="flex flex-wrap gap-2">
                  {detectedQuickCommands.map((c) => (
                    <button
                      key={`detected-${c.label}-${c.command}`}
                      type="button"
                      disabled={busyRun || project.pathState === 'missing'}
                      onClick={() => void handleRun(c.command)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 disabled:opacity-40 cursor-pointer"
                    >
                      <Play className="w-3 h-3 text-emerald-600 fill-current" />
                      <span className="font-medium">{c.label}</span>
                    </button>
                  ))}
                  {(project.commands ?? []).map((c, idx) => (
                    <div
                      key={`custom-${idx}-${c.command}`}
                      className="inline-flex items-center rounded-lg border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/60 dark:bg-indigo-500/10 overflow-hidden"
                    >
                      <button
                        type="button"
                        disabled={busyRun || project.pathState === 'missing'}
                        onClick={() => void handleRun(c.command)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-indigo-800 dark:text-indigo-200 disabled:opacity-40 cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        <span className="font-medium">{c.label}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveCustomCommand(idx)}
                        className="px-1.5 py-1.5 text-indigo-400 hover:text-red-500 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <form onSubmit={(e) => void handleSaveRunConfig(e)} className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    启动命令 {project.detectedRunCommand ? `（自动识别：${project.detectedRunCommand}）` : ''}
                  </span>
                  <input
                    value={cmdDraft}
                    onChange={(e) => {
                      runConfigDirtyRef.current = true;
                      setCmdDraft(e.target.value);
                    }}
                    placeholder="例如：npm run dev 或 python3 app.py"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    预览地址（可选）
                  </span>
                  <input
                    value={urlDraft}
                    onChange={(e) => {
                      runConfigDirtyRef.current = true;
                      setUrlDraft(e.target.value);
                    }}
                    placeholder="例如：http://127.0.0.1:5173"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <div className="flex items-center justify-between">
                  <button
                    type="submit"
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer"
                  >
                    保存配置
                  </button>
                  {cmdSaved && <span className="text-xs text-emerald-600">已保存</span>}
                </div>
              </form>

              {/* Terminal Logs */}
              <div className="rounded-xl bg-zinc-950 text-zinc-200 p-4 font-mono text-xs h-72 overflow-y-auto space-y-1 border border-zinc-800">
                {logs.length === 0 ? (
                  <div className="text-zinc-500">尚未运行，点击「启动」或任意快捷命令查看实时日志…</div>
                ) : (
                  logs.map((l, idx) => (
                    <div
                      key={idx}
                      className={`whitespace-pre-wrap break-all ${
                        l.stream === 'stderr'
                          ? 'text-amber-300'
                          : l.stream === 'system'
                            ? 'text-emerald-400'
                            : 'text-zinc-200'
                      }`}
                    >
                      {l.text}
                    </div>
                  ))
                )}
                <div ref={logEndRef} />
              </div>

              {/* .env Checklist (keys only) */}
              {inspectData && inspectData.envKeys.length > 0 && (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                      <KeyRound className="w-3.5 h-3.5 text-zinc-400" />
                      环境变量 (.env) 键名检查
                    </span>
                    <span className="text-[11px] text-zinc-400">不读取敏感值</span>
                  </div>
                  <div className="divide-y divide-zinc-100 dark:divide-zinc-800 rounded-lg border border-zinc-100 dark:border-zinc-800 overflow-hidden">
                    {inspectData.envKeys.map((item) => (
                      <div key={item.key} className="flex items-center justify-between px-3 py-2 text-xs">
                        <code className="font-mono text-zinc-800 dark:text-zinc-200 truncate">{item.key}</code>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            item.filled
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {item.filled ? '已配置' : '未填写'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Cover & Links moved out of main recall screen to keep overview clean */}
              <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 overflow-hidden">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void uploadCoverFile(file);
                  }}
                  className="hidden"
                />
                {project.coverUrl && (
                  <img src={project.coverUrl} alt="" className="w-full h-36 object-cover border-b border-zinc-200/70 dark:border-zinc-800" />
                )}
                <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-zinc-500">
                    <ImageIcon className="w-3.5 h-3.5" />
                    {project.coverUrl ? '项目封面' : '封面图片（在此页面可直接 ⌘V 粘贴）'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyCover}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-xs cursor-pointer"
                    >
                      {busyCover ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                      上传
                    </button>
                    {safeLiveUrl && (
                      <button
                        type="button"
                        disabled={busyCover}
                        onClick={async () => {
                          setCoverError(null);
                          setBusyCover(true);
                          try {
                            await api.captureCover(project.id, safeLiveUrl);
                            await loadDossier();
                            onChanged();
                          } catch (err) {
                            setCoverError((err as Error).message);
                          } finally {
                            setBusyCover(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-xs cursor-pointer"
                      >
                        <Camera className="w-3 h-3" />
                        截图
                      </button>
                    )}
                    {project.coverUrl && (
                      <button
                        type="button"
                        disabled={busyCover}
                        onClick={async () => {
                          setBusyCover(true);
                          try {
                            await api.deleteCover(project.id);
                            await loadDossier();
                            onChanged();
                          } finally {
                            setBusyCover(false);
                          }
                        }}
                        className="text-red-600 px-2 py-1 text-xs cursor-pointer"
                      >
                        移除
                      </button>
                    )}
                  </div>
                </div>
                {coverError && <div className="px-3.5 pb-2 text-xs text-red-600">{coverError}</div>}
              </div>

              <form onSubmit={(e) => void handleSaveLinks(e)} className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">项目链接</span>
                  <div className="flex items-center gap-2">
                    {linksSaved && <span className="text-emerald-600">已保存</span>}
                    <button
                      type="submit"
                      className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1 text-xs cursor-pointer"
                    >
                      保存链接
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    value={repoUrlDraft}
                    onChange={(e) => {
                      linksDirtyRef.current = true;
                      setRepoUrlDraft(e.target.value);
                    }}
                    placeholder="GitHub 仓库 https://..."
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1.5 font-mono text-xs"
                  />
                  <input
                    value={deployUrlDraft}
                    onChange={(e) => {
                      linksDirtyRef.current = true;
                      setDeployUrlDraft(e.target.value);
                    }}
                    placeholder="线上地址 https://..."
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </form>
            </div>
          )}

          {tab === 'details' && (
            <div className="space-y-4">
              <div className="inline-flex items-center gap-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 p-1">
                <button
                  type="button"
                  onClick={() => setDetailsView('readme')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    detailsView === 'readme'
                      ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  README 说明书
                </button>
                <button
                  type="button"
                  onClick={() => setDetailsView('board')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    detailsView === 'board'
                      ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <LayoutDashboard className="w-3.5 h-3.5" />
                  完整环境探测
                </button>
              </div>

              {detailsView === 'readme' ? (
                readme ? (
                  <div className="space-y-2">
                    <div className="text-[11px] font-mono text-zinc-400 uppercase">{readme.file}</div>
                    <MarkdownView content={readme.content} />
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-8 text-center text-sm text-zinc-400">
                    {readmeLoadedFor === projectId ? '该项目目录下暂无 README.md' : '加载中…'}
                  </div>
                )
              ) : (
                <ConfigBoard
                  projectId={project.id}
                  refreshTick={refreshTick}
                  onChanged={() => {
                    void loadBoard();
                    onChanged();
                  }}
                  onOpenRun={() => setTab('run')}
                  onOpenReadme={() => setDetailsView('readme')}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
