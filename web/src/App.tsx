import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderPlus,
  Layers,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { api, STAGE_META, type Project, type ProjectStage } from './api';
import { ProjectCard } from './components/ProjectCard';
import { ProjectDrawer } from './components/ProjectDrawer';
import { AddProjectModal } from './components/AddProjectModal';
import { SettingsModal } from './components/SettingsModal';

type FilterKind = 'all' | 'running' | ProjectStage;

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [query, setQuery] = useState('');
  const [ftsHitIds, setFtsHitIds] = useState<Set<string> | null>(null);

  const [selected, setSelected] = useState<{
    id: string;
    tab: 'board' | 'readme' | 'run' | 'notes' | 'activity';
  } | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [refreshTick, setRefreshTick] = useState(0);
  const [logTick, setLogTick] = useState(0);
  const [dark, setDark] = useState(() => localStorage.getItem('studio-theme') === 'dark');

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('studio-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // Cmd+K focuses search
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

  const loadProjects = async () => {
    try {
      const res = await api.listProjects(includeArchived);
      setProjects(res.projects);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProjects();
  }, [refreshTick, includeArchived]);

  // SSE live updates
  useEffect(() => {
    const es = new EventSource('/api/stream');
    const bump = () => setRefreshTick((t) => t + 1);
    es.addEventListener('projects_changed', bump);
    es.addEventListener('project_updated', bump);
    es.addEventListener('events_added', bump);
    es.addEventListener('runner_state', bump);
    es.addEventListener('runner_log', () => setLogTick((t) => t + 1));
    return () => es.close();
  }, []);

  // Debounced FTS5 search to match inside notes/commits too
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setFtsHitIds(null);
      return;
    }
    const timer = setTimeout(() => {
      void api.search(q).then((res) => {
        setFtsHitIds(new Set(res.groups.map((g) => g.projectId)));
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [query]);

  const counts = useMemo(() => {
    const running = projects.filter((p) => p.runtime.running).length;
    const byStage: Record<ProjectStage, number> = { ready: 0, wip: 0, experiment: 0, shelved: 0 };
    for (const p of projects) {
      byStage[p.stage] = (byStage[p.stage] ?? 0) + 1;
    }
    return { all: projects.length, running, ...byStage };
  }, [projects]);

  const visibleProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === 'running' && !p.runtime.running) return false;
      if (filter !== 'all' && filter !== 'running' && p.stage !== filter) return false;
      if (!q) return true;
      const localMatch =
        p.name.toLowerCase().includes(q) ||
        (p.summary ?? '').toLowerCase().includes(q) ||
        (p.aiProfile?.summary ?? '').toLowerCase().includes(q) ||
        (p.repoUrl ?? '').toLowerCase().includes(q) ||
        (p.deployUrl ?? '').toLowerCase().includes(q) ||
        p.stack.some((s) => s.toLowerCase().includes(q)) ||
        p.path.toLowerCase().includes(q);
      return localMatch || Boolean(ftsHitIds?.has(p.id));
    });
  }, [projects, filter, query, ftsHitIds]);

  const filterPills: Array<{ id: FilterKind; label: string; count: number; dot?: boolean }> = [
    { id: 'all', label: '全部', count: counts.all },
    { id: 'running', label: '运行中', count: counts.running, dot: counts.running > 0 },
    { id: 'ready', label: STAGE_META.ready.label, count: counts.ready },
    { id: 'wip', label: STAGE_META.wip.label, count: counts.wip },
    { id: 'experiment', label: STAGE_META.experiment.label, count: counts.experiment },
    { id: 'shelved', label: STAGE_META.shelved.label, count: counts.shelved },
  ];

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      {/* Sticky Studio Top Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 dark:border-zinc-800/80 bg-white/80 dark:bg-zinc-950/80 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-8 h-8 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 flex items-center justify-center shadow-xs">
              <Layers className="w-4 h-4" />
            </div>
            <span className="font-semibold text-base tracking-tight">作品展架</span>
          </div>

          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索项目名、功能说明、笔记… (⌘K)"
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

      {/* Main Gallery */}
      <main className="max-w-6xl mx-auto px-5 py-7 space-y-6">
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
                  {pill.dot && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />}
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

        {/* Grid */}
        {loading ? (
          <div className="py-20 text-center text-sm text-zinc-400">加载展架中…</div>
        ) : visibleProjects.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-zinc-300 dark:border-zinc-800 bg-white/60 dark:bg-zinc-900/40 py-20 px-6 text-center">
            <div className="w-14 h-14 rounded-2xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center mx-auto mb-4 text-zinc-400">
              <FolderPlus className="w-7 h-7" />
            </div>
            <h2 className="text-base font-semibold text-zinc-800 dark:text-zinc-200">
              {projects.length === 0 ? '展架还是空的' : '没有符合条件的项目'}
            </h2>
            <p className="text-sm text-zinc-500 mt-1.5 max-w-sm mx-auto">
              {projects.length === 0
                ? '把你散落在不同路径下的 AI 项目添加进来，一键查看说明、一键启动运行。'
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
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {visibleProjects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                onSelect={(p, tab = 'board') => setSelected({ id: p.id, tab })}
                onRefresh={() => setRefreshTick((t) => t + 1)}
                onRemoved={(id) => {
                  setProjects((prev) => prev.filter((p) => p.id !== id));
                  if (selected?.id === id) setSelected(null);
                  setRefreshTick((t) => t + 1);
                }}
              />
            ))}
          </div>
        )}
      </main>

      {selected && (
        <ProjectDrawer
          projectId={selected.id}
          initialTab={selected.tab}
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
          onClose={() => setShowAdd(false)}
          onImported={() => setRefreshTick((t) => t + 1)}
        />
      )}

      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}
