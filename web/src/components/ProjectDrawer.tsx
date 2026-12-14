import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  Check,
  Clock,
  Code2,
  Copy,
  Edit3,
  ExternalLink,
  FolderOpen,
  NotebookPen,
  Pin,
  Play,
  Plus,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  ACCENT_STYLES,
  api,
  EVENT_TYPE_LABEL,
  formatDateTime,
  formatRelativeTime,
  ICON_CHOICES,
  STAGE_META,
  type Dossier,
  type LogLine,
  type Note,
  type ProjectStage,
} from '../api';
import { MarkdownView } from './MarkdownView';

interface Props {
  projectId: string;
  initialTab: 'readme' | 'run' | 'notes' | 'activity';
  refreshTick: number;
  logTick: number;
  onClose: () => void;
  onChanged: () => void;
}

const NOTE_KIND_LABEL: Record<Note['kind'], string> = {
  progress: '进展',
  decision: '决策',
  milestone: '里程碑',
  abandon: '搁置原因',
};

export function ProjectDrawer({
  projectId,
  initialTab,
  refreshTick,
  logTick,
  onClose,
  onChanged,
}: Props) {
  const [tab, setTab] = useState<'readme' | 'run' | 'notes' | 'activity'>(initialTab);
  const [dossier, setDossier] = useState<Dossier | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [readme, setReadme] = useState<{ file: string; content: string } | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [copiedPath, setCopiedPath] = useState(false);

  // Appearance picker
  const [pickingVisual, setPickingVisual] = useState(false);

  // Summary edit
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');

  // Run config
  const [cmdDraft, setCmdDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [cmdSaved, setCmdSaved] = useState(false);
  const [busyRun, setBusyRun] = useState(false);

  // Notes
  const [noteKind, setNoteKind] = useState<Note['kind']>('progress');
  const [noteContent, setNoteContent] = useState('');
  const [notePin, setNotePin] = useState(true);

  // Path repoint
  const [repointing, setRepointing] = useState(false);
  const [pathDraft, setPathDraft] = useState('');

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, projectId]);

  const loadDossier = async () => {
    try {
      setLoadError(null);
      const data = await api.getDossier(projectId);
      setDossier(data);
      setCmdDraft(data.project.runCommand ?? data.project.detectedRunCommand ?? '');
      setUrlDraft(data.project.previewUrl ?? '');
      if (data.project.unreadCount > 0) {
        void api.markProjectSeen(projectId);
      }
    } catch (err) {
      setLoadError((err as Error).message);
    }
  };

  const loadReadme = async () => {
    try {
      const res = await api.getReadme(projectId);
      setReadme(res.readme);
    } catch {
      // ignore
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

  useEffect(() => {
    void loadDossier();
    void loadReadme();
  }, [projectId, refreshTick]);

  useEffect(() => {
    void loadLogs();
  }, [projectId, logTick]);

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
          className="w-full max-w-2xl bg-white dark:bg-zinc-900 h-full p-8 text-sm text-zinc-500 flex flex-col gap-3"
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
            <div>加载中…</div>
          )}
        </div>
      </div>
    );
  }

  const { project, pinnedProgress, workSessions, notes } = dossier;
  const accent = ACCENT_STYLES[project.accent] ?? ACCENT_STYLES.indigo;
  const liveUrl = project.runtime.url || project.previewUrl;

  const updateProject = async (patch: Record<string, unknown>) => {
    await api.patchProject(project.id, patch);
    await loadDossier();
    onChanged();
  };

  const handleCopyPath = () => {
    void navigator.clipboard.writeText(project.path);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1500);
  };

  const handleRun = async () => {
    setBusyRun(true);
    try {
      const cmd = cmdDraft.trim() || project.runCommand || project.detectedRunCommand || undefined;
      if (cmd && cmd !== project.runCommand) {
        await api.patchProject(project.id, { runCommand: cmd });
      }
      await api.runProject(project.id, cmd);
      setTab('run');
      await loadDossier();
      await loadLogs();
      onChanged();
    } catch (err) {
      alert((err as Error).message);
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
    } finally {
      setBusyRun(false);
    }
  };

  const handleSaveRunConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateProject({
      runCommand: cmdDraft.trim() || null,
      previewUrl: urlDraft.trim() || null,
    });
    setCmdSaved(true);
    setTimeout(() => setCmdSaved(false), 1500);
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteContent.trim()) return;
    await api.addNote(project.id, {
      kind: noteKind,
      content: noteContent.trim(),
      pinned: noteKind === 'progress' && notePin,
    });
    setNoteContent('');
    await loadDossier();
    onChanged();
  };

  const handleDelete = async () => {
    if (!confirm(`确定从展架移除「${project.name}」吗？（不会删除磁盘上的项目文件）`)) return;
    await api.deleteProject(project.id);
    onChanged();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/35 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-white dark:bg-zinc-900 h-full shadow-2xl border-l border-zinc-200 dark:border-zinc-800 flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className={`bg-gradient-to-br ${accent.banner} px-6 pt-5 pb-4 border-b border-zinc-200/70 dark:border-zinc-800`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3.5 min-w-0">
              <button
                onClick={() => setPickingVisual((v) => !v)}
                title="点击更换图标与配色"
                className={`w-12 h-12 rounded-2xl flex items-center justify-center text-2xl shrink-0 ring-1 ring-black/5 dark:ring-white/10 hover:scale-105 transition cursor-pointer ${accent.iconBg}`}
              >
                {project.icon}
              </button>
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-zinc-900 dark:text-zinc-100 truncate">
                  {project.name}
                </h2>
                <button
                  onClick={handleCopyPath}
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

          {/* Icon & Accent Picker */}
          {pickingVisual && (
            <div className="mt-3 rounded-xl bg-white/90 dark:bg-zinc-900/90 border border-zinc-200 dark:border-zinc-700 p-3 space-y-2.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                {ICON_CHOICES.map((ic) => (
                  <button
                    key={ic}
                    onClick={() => updateProject({ icon: ic })}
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
                    onClick={() => updateProject({ accent: key })}
                    className={`w-5 h-5 rounded-full ${st.dot} cursor-pointer ${
                      project.accent === key ? 'ring-2 ring-offset-2 ring-zinc-900 dark:ring-zinc-100 dark:ring-offset-zinc-900' : ''
                    }`}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Stage switcher + Action buttons */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {(Object.keys(STAGE_META) as ProjectStage[]).map((st) => (
                <button
                  key={st}
                  onClick={() => updateProject({ stage: st })}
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

            <div className="flex items-center gap-1.5">
              {project.runtime.running ? (
                <>
                  {liveUrl && (
                    <a
                      href={liveUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      打开网页
                    </a>
                  )}
                  <button
                    onClick={handleStop}
                    disabled={busyRun}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-400 px-3 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                </>
              ) : (
                <button
                  onClick={handleRun}
                  disabled={busyRun || project.pathState === 'missing'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Play className="w-3 h-3 fill-current" />
                  启动
                </button>
              )}

              <button
                onClick={() => api.openProject(project.id, 'finder')}
                title="在 Finder 打开"
                className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-white cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => api.openProject(project.id, 'terminal')}
                title="在终端打开"
                className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-white cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => api.openProject(project.id, 'cursor')}
                title="在 Cursor 打开"
                className="p-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-700 bg-white/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-white cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Drawer Tabs */}
        <div className="px-6 flex items-center gap-1 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/30">
          {[
            { id: 'readme', label: '说明书', icon: BookOpen },
            { id: 'run', label: project.runtime.running ? '运行中 ●' : '运行与日志', icon: Terminal },
            { id: 'notes', label: `手记 (${notes.length})`, icon: NotebookPen },
            { id: 'activity', label: '最近改动', icon: Clock },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition cursor-pointer ${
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
          {tab === 'readme' && (
            <>
              {/* Editable 1-line summary */}
              <div className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 p-3.5">
                {editingSummary ? (
                  <div className="flex gap-2">
                    <input
                      value={summaryDraft}
                      onChange={(e) => setSummaryDraft(e.target.value)}
                      placeholder="一句话说明这个作品是做什么的…"
                      className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-sm"
                    />
                    <button
                      onClick={async () => {
                        await updateProject({ summary: summaryDraft.trim() || null });
                        setEditingSummary(false);
                      }}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1 text-xs cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm text-zinc-700 dark:text-zinc-300">
                      {project.summary || <span className="text-zinc-400">暂无一句话说明</span>}
                    </p>
                    <button
                      onClick={() => {
                        setSummaryDraft(project.summary ?? '');
                        setEditingSummary(true);
                      }}
                      className="text-xs text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Edit3 className="w-3 h-3" />
                      编辑
                    </button>
                  </div>
                )}
              </div>

              {pinnedProgress && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-500/30 bg-blue-50/70 dark:bg-blue-500/10 px-4 py-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-300">
                    <Pin className="w-3.5 h-3.5" />
                    当前进展 · {formatRelativeTime(pinnedProgress.createdAt)}
                  </div>
                  <p className="text-sm text-zinc-800 dark:text-zinc-200 mt-1 whitespace-pre-wrap">
                    {pinnedProgress.content}
                  </p>
                </div>
              )}

              {readme ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-mono text-zinc-400 uppercase">{readme.file}</div>
                  <MarkdownView content={readme.content} />
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-8 text-center text-sm text-zinc-400">
                  该项目目录下暂无 README.md
                </div>
              )}
            </>
          )}

          {tab === 'run' && (
            <div className="space-y-4">
              <form onSubmit={handleSaveRunConfig} className="space-y-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    启动命令 {project.detectedRunCommand ? `（自动识别：${project.detectedRunCommand}）` : ''}
                  </span>
                  <input
                    value={cmdDraft}
                    onChange={(e) => setCmdDraft(e.target.value)}
                    placeholder="例如：npm run dev 或 python3 app.py"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                    预览地址（可选，运行后会自动从日志识别 localhost 地址）
                  </span>
                  <input
                    value={urlDraft}
                    onChange={(e) => setUrlDraft(e.target.value)}
                    placeholder="例如：http://127.0.0.1:5173"
                    className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <div className="flex items-center justify-between">
                  <button
                    type="submit"
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    保存配置
                  </button>
                  {cmdSaved && <span className="text-xs text-emerald-600">已保存</span>}
                </div>
              </form>

              <div className="rounded-xl bg-zinc-950 text-zinc-200 p-4 font-mono text-xs h-80 overflow-y-auto space-y-1 border border-zinc-800">
                {logs.length === 0 ? (
                  <div className="text-zinc-500">尚未运行，点击右上角「启动」按钮查看实时日志…</div>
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
            </div>
          )}

          {tab === 'notes' && (
            <div className="space-y-4">
              <form onSubmit={handleAddNote} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <select
                    value={noteKind}
                    onChange={(e) => setNoteKind(e.target.value as Note['kind'])}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-xs"
                  >
                    <option value="progress">进展</option>
                    <option value="decision">决策</option>
                    <option value="milestone">里程碑</option>
                    <option value="abandon">搁置原因</option>
                  </select>
                  {noteKind === 'progress' && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-zinc-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={notePin}
                        onChange={(e) => setNotePin(e.target.checked)}
                      />
                      置顶到说明书顶部
                    </label>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="记下怎么用、做到哪一步、下次想改什么…"
                  className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加手记
                  </button>
                </div>
              </form>

              <div className="space-y-2.5">
                {notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 p-3.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                          {NOTE_KIND_LABEL[n.kind]}
                        </span>
                        <span className="text-zinc-400">{formatRelativeTime(n.createdAt)}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        {n.kind === 'progress' && (
                          <button
                            onClick={async () => {
                              await api.patchNote(n.id, { pinned: !n.pinned });
                              await loadDossier();
                            }}
                            className={`p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer ${
                              n.pinned ? 'text-blue-600' : 'text-zinc-400'
                            }`}
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          onClick={async () => {
                            await api.deleteNote(n.id);
                            await loadDossier();
                          }}
                          className="p-1 rounded hover:bg-red-500/10 text-zinc-400 hover:text-red-500 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap">
                      {n.content}
                    </p>
                  </div>
                ))}
              </div>
            </div>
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
                      {s.events.slice(0, 8).map((ev) => (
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
                        updateProject({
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
                    onClick={handleDelete}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-red-600 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    从展架移除
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
