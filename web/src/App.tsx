import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  ChevronDown,
  Clock,
  FolderPlus,
  Layers,
  Moon,
  Plus,
  Rocket,
  Search,
  Settings,
  Sparkles,
  Sun,
} from 'lucide-react';
import {
  api,
  EVENT_TYPE_LABEL,
  formatRelativeTime,
  STAGE_META,
  type DrawerTab,
  type Project,
  type UnseenGroup,
} from './api';
import { ProjectCard } from './components/ProjectCard';
import { ProjectDrawer } from './components/ProjectDrawer';
import { AddProjectModal } from './components/AddProjectModal';
import { SettingsModal } from './components/SettingsModal';

type FilterKind = 'all' | 'unread' | 'running' | 'wip' | 'experiment' | 'ready' | 'dormant';

function isDormant(p: Project): boolean {
  return p.stalled || p.stage === 'shelved';
}

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [unseenGroups, setUnseenGroups] = useState<UnseenGroup[]>([]);
  const [unseenExpanded, setUnseenExpanded] = useState(false);
  const [dormantCollapsed, setDormantCollapsed] = useState(true);
  const [platform, setPlatform] = useState<string>('darwin');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [ftsHitIds, setFtsHitIds] = useState<Set<string> | null>(null);

  const [selected, setSelected] = useState<{ id: string; tab: DrawerTab } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [refreshTick, setRefreshTick] = useState(0);
  const [logTick, setLogTick] = useState(0);
  const [dark, setDark] = useState(() => localStorage.getItem('studio-theme') === 'dark');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('studio-theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    void api
      .getStatus()
      .then((s) => {
        if (s.platform) setPlatform(s.platform);
      })
      .catch(() => {
        // ignore
      });
  }, []);

  // Cmd/Ctrl+K focuses search, Esc closes overlays
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape') {
        setSelected(null);
        setShowAdd(false);
        setShowSettings(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const loadData = async () => {
    try {
      const [projRes, unseenRes] = await Promise.all([
        api.listProjects(includeArchived),
        api.getUnseenEvents().catch(() => ({ groups: [] as UnseenGroup[] })),
      ]);
      setProjects(projRes.projects);
      setUnseenGroups(unseenRes.groups);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [refreshTick, includeArchived]);

  // SSE live updates
  useEffect(() => {
    const es = new EventSource('/api/stream');
    const bump = () => setRefreshTick((t) => t + 1);
    es.addEventListener('projects_changed', bump);
    es.addEventListener('project_updated', bump);
    es.addEventListener('project_seen', bump);
    es.addEventListener('seen_all', bump);
    es.addEventListener('events_added', bump);
    es.addEventListener('runner_state', bump);
    es.addEventListener('runner_log', () => setLogTick((t) => t + 1));
    return () => es.close();
  }, []);

  // Debounced FTS5 search with sequence guard to avoid stale responses overwriting newer queries
  useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeqRef.current;
    if (!q) {
      setFtsHitIds(null);
      return;
    }
    const timer = setTimeout(() => {
      void api
        .search(q)
        .then((res) => {
          if (searchSeqRef.current !== seq) return;
          setFtsHitIds(new Set(res.groups.map((g) => g.projectId)));
        })
        .catch(() => {
          if (searchSeqRef.current !== seq) return;
          setFtsHitIds(null);
        });
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const counts = useMemo(() => {
    let unreadProjects = 0;
    let running = 0;
    let wip = 0;
    let experiment = 0;
    let ready = 0;
    let dormant = 0;
    for (const p of projects) {
      if (p.unreadCount > 0) unreadProjects++;
      if (p.runtime.running) running++;
      if (isDormant(p)) {
        dormant++;
      } else if (p.stage === 'ready') {
        ready++;
      } else if (p.stage === 'experiment') {
        experiment++;
      } else {
        wip++;
      }
    }
    return { all: projects.length, unread: unreadProjects, running, wip, experiment, ready, dormant };
  }, [projects]);

  const totalUnreadEvents = useMemo(
    () => unseenGroups.reduce((sum, g) => sum + g.events.length, 0),
    [unseenGroups],
  );

  const visibleProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === 'unread' && p.unreadCount <= 0) return false;
      if (filter === 'running' && !p.runtime.running) return false;
      if (filter === 'dormant' && !isDormant(p)) return false;
      if (filter === 'ready' && (p.stage !== 'ready' || isDormant(p))) return false;
      if (filter === 'wip' && (p.stage !== 'wip' || isDormant(p))) return false;
      if (filter === 'experiment' && (p.stage !== 'experiment' || isDormant(p))) return false;
      if (!q) return true;
      const localMatch =
        p.name.toLowerCase().includes(q) ||
        (p.summary ?? '').toLowerCase().includes(q) ||
        (p.pinnedProgress ?? '').toLowerCase().includes(q) ||
        (p.aiProfile?.summary ?? '').toLowerCase().includes(q) ||
        (p.aiProfile?.purpose ?? '').toLowerCase().includes(q) ||
        (p.repoUrl ?? '').toLowerCase().includes(q) ||
        (p.deployUrl ?? '').toLowerCase().includes(q) ||
        p.stack.some((s) => s.toLowerCase().includes(q)) ||
        p.path.toLowerCase().includes(q);
      return localMatch || Boolean(ftsHitIds?.has(p.id));
    });
  }, [projects, filter, query, ftsHitIds]);

  const groupedSections = useMemo(() => {
    const activeDev: Project[] = [];
    const readyTools: Project[] = [];
    const dormant: Project[] = [];
    for (const p of visibleProjects) {
      if (isDormant(p)) dormant.push(p);
      else if (p.stage === 'ready') readyTools.push(p);
      else activeDev.push(p);
    }
    return { activeDev, readyTools, dormant };
  }, [visibleProjects]);

  const showGrouped = filter === 'all' && !query.trim() && visibleProjects.length > 0;

  const filterPills: Array<{ id: FilterKind; label: string; count: number; highlight?: 'indigo' | 'emerald' }> = [
    { id: 'all', label: '全部', count: counts.all },
    ...(counts.unread > 0 || filter === 'unread'
      ? [{ id: 'unread' as const, label: '有新变动', count: counts.unread, highlight: 'indigo' as const }]
      : []),
    { id: 'wip', label: STAGE_META.wip.label, count: counts.wip },
    { id: 'experiment', label: STAGE_META.experiment.label, count: counts.experiment },
    { id: 'ready', label: STAGE_META.ready.label, count: counts.ready },
    ...(counts.dormant > 0 || filter === 'dormant'
      ? [{ id: 'dormant' as const, label: '待唤醒 / 停滞', count: counts.dormant }]
      : []),
    ...(counts.running > 0 || filter === 'running'
      ? [{ id: 'running' as const, label: '运行中', count: counts.running, highlight: 'emerald' as const }]
      : []),
  ];

  const handleMarkAllSeen = async () => {
    try {
      await api.markAllSeen();
      setUnseenGroups([]);
      setUnseenExpanded(false);
      setRefreshTick((t) => t + 1);
    } catch {
      // ignore
    }
  };

  const renderCard = (project: Project) => (
    <ProjectCard
      key={project.id}
      project={project}
      platform={platform}
      onSelect={(p, tab = 'overview') => setSelected({ id: p.id, tab })}
      onRefresh={() => setRefreshTick((t) => t + 1)}
      onRemoved={(id) => {
        setProjects((prev) => prev.filter((p) => p.id !== id));
        if (selected?.id === id) setSelected(null);
        setRefreshTick((t) => t + 1);
      }}
    />
  );

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      {/* Sticky Top Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 dark:border-zinc-800/80 bg-white/85 dark:bg-zinc-950/85 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shadow-xs">
              <Layers className="w-4 h-4" />
            </div>
            <div className="leading-tight">
              <div className="font-semibold text-sm tracking-tight">AI-Center</div>
              <div className="text-[10px] text-zinc-400">项目记忆与 Runbook</div>
            </div>
          </div>

          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目、进展、手记、提交记录… (⌘K)"
              className="w-full rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900 pl-10 pr-3.5 py-2 text-sm placeholder:text-zinc-400 focus:bg-white dark:focus:bg-zinc-900 focus:border-zinc-400 dark:focus:border-zinc-600 focus:outline-none transition"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-700 dark:hover:bg-white text-white dark:text-zinc-900 px-3.5 py-2 text-xs font-medium shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              添加项目
            </button>
            <button
              onClick={() => setDark((d) => !d)}
              title="切换深色/浅色"
              className="p-2 rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition cursor-pointer"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              onClick={() => setShowSettings(true)}
              title="设置"
              className="p-2 rounded-xl border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-900 transition cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-5 py-6 space-y-6">
        {/* "上次之后" Unseen Activity Strip (activates existing backend tracking) */}
        {unseenGroups.length > 0 && (
          <section className="rounded-2xl border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-500/[0.08] overflow-hidden">
            <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setUnseenExpanded((v) => !v)}
                className="inline-flex items-center gap-2 text-xs font-medium text-indigo-800 dark:text-indigo-200 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-300" />
                <span>
                  上次查看后，<strong>{unseenGroups.length}</strong> 个项目共有{' '}
                  <strong>{totalUnreadEvents}</strong> 条新变动
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${unseenExpanded ? '' : '-rotate-90'}`}
                />
              </button>
              <button
                type="button"
                onClick={() => void handleMarkAllSeen()}
                className="inline-flex items-center gap-1 rounded-lg bg-white/80 dark:bg-zinc-900/70 border border-indigo-200 dark:border-indigo-500/30 px-2.5 py-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-200 hover:bg-white dark:hover:bg-zinc-900 transition cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                全部标为已读
              </button>
            </div>
            {unseenExpanded && (
              <div className="border-t border-indigo-200/60 dark:border-indigo-500/20 divide-y divide-indigo-200/50 dark:divide-indigo-500/15 bg-white/60 dark:bg-zinc-950/30">
                {unseenGroups.slice(0, 6).map((group) => (
                  <div
                    key={group.project.id}
                    className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {group.project.icon} {group.project.name}
                        </span>
                        <span className="rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.5 text-[10px] font-medium">
                          +{group.events.length}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] shrink-0">
                          {EVENT_TYPE_LABEL[group.events[0].type] ?? group.events[0].type}
                        </span>
                        <span className="truncate">{group.events[0].title}</span>
                        <span className="shrink-0 text-zinc-400">
                          · {formatRelativeTime(group.events[0].occurredAt)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelected({ id: group.project.id, tab: 'activity' })}
                      className="self-start sm:self-center shrink-0 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      查看改动
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {filterPills.map((pill) => {
              const active = filter === pill.id;
              return (
                <button
                  key={pill.id}
                  onClick={() => setFilter(pill.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 shadow-xs'
                      : 'bg-white dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-zinc-700'
                  }`}
                >
                  {pill.highlight === 'emerald' && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  )}
                  {pill.highlight === 'indigo' && (
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />
                  )}
                  <span>{pill.label}</span>
                  <span className={`text-[11px] ${active ? 'opacity-70' : 'text-zinc-400'}`}>
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-zinc-500 cursor-pointer">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
              className="rounded border-zinc-300"
            />
            显示已归档
          </label>
        </div>

        {/* Content */}
        {loading ? (
          <div className="py-20 text-center text-sm text-zinc-400">加载项目记忆中…</div>
        ) : visibleProjects.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-zinc-300 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/40 py-20 px-6 text-center">
            <div className="w-14 h-14 rounded-2xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mx-auto mb-4 text-zinc-400">
              <FolderPlus className="w-7 h-7" />
            </div>
            <h2 className="text-base font-semibold text-zinc-800 dark:text-zinc-200">
              {projects.length === 0 ? '还没有纳入记忆的项目' : '没有符合条件的项目'}
            </h2>
            <p className="text-sm text-zinc-500 mt-1.5 max-w-sm mx-auto">
              {projects.length === 0
                ? '把散落在电脑各处的 AI 项目加进来，自动追踪改动、提炼 30 秒 Runbook，一键复制上下文给 Cursor 续写。'
                : '换个筛选状态或清空搜索关键词试试。'}
            </p>
            {projects.length === 0 && (
              <button
                onClick={() => setShowAdd(true)}
                className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 py-2 text-sm font-medium hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                添加第一个项目
              </button>
            )}
          </div>
        ) : showGrouped ? (
          <div className="space-y-8">
            {/* Group 1: Active development & experiments */}
            {groupedSections.activeDev.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center gap-2 px-0.5">
                  <Sparkles className="w-4 h-4 text-blue-500" />
                  <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                    正在推进 · 研发与实验
                  </h2>
                  <span className="text-xs text-zinc-400">{groupedSections.activeDev.length}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {groupedSections.activeDev.map(renderCard)}
                </div>
              </section>
            )}

            {/* Group 2: Ready tools */}
            {groupedSections.readyTools.length > 0 && (
              <section className="space-y-3">
                <div className="flex items-center gap-2 px-0.5">
                  <Rocket className="w-4 h-4 text-emerald-500" />
                  <h2 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                    拿来即用 · 已完成工具
                  </h2>
                  <span className="text-xs text-zinc-400">{groupedSections.readyTools.length}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {groupedSections.readyTools.map(renderCard)}
                </div>
              </section>
            )}

            {/* Group 3: Dormant / Stalled / Shelved (collapsible to keep focus sharp) */}
            {groupedSections.dormant.length > 0 && (
              <section className="space-y-3">
                <button
                  type="button"
                  onClick={() => setDormantCollapsed((v) => !v)}
                  className="flex items-center gap-2 px-0.5 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 transition cursor-pointer"
                >
                  <Clock className="w-4 h-4 text-zinc-400" />
                  <h2 className="text-sm font-semibold">
                    待唤醒 · 长期停滞与搁置
                  </h2>
                  <span className="text-xs text-zinc-400">{groupedSections.dormant.length}</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${dormantCollapsed ? '-rotate-90' : ''}`}
                  />
                </button>
                {!dormantCollapsed && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 opacity-85">
                    {groupedSections.dormant.map(renderCard)}
                  </div>
                )}
              </section>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {visibleProjects.map(renderCard)}
          </div>
        )}
      </main>

      {selected && (
        <ProjectDrawer
          projectId={selected.id}
          initialTab={selected.tab}
          platform={platform}
          refreshTick={refreshTick}
          logTick={logTick}
          onClose={() => setSelected(null)}
          onChanged={() => setRefreshTick((t) => t + 1)}
          onRemoved={(id) => {
            setProjects((prev) => prev.filter((p) => p.id !== id));
            setSelected(null);
            setRefreshTick((t) => t + 1);
          }}
        />
      )}

      {showAdd && (
        <AddProjectModal
          platform={platform}
          onClose={() => setShowAdd(false)}
          onImported={() => setRefreshTick((t) => t + 1)}
        />
      )}

      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}
