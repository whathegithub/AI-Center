import React, { useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  Circle,
  ClipboardCopy,
  Clock,
  FilePlus2,
  FileText,
  Map as MapIcon,
  Target,
} from 'lucide-react';
import {
  api,
  copyTextToClipboard,
  formatRelativeTime,
  type Project,
  type ProjectMapModuleStatus,
  type ProjectMapPayload,
} from '../api';

interface Props {
  project: Project;
  onRefreshAll: () => Promise<void>;
  onError: (msg: string) => void;
}

const MODULE_STATUS_META: Record<
  ProjectMapModuleStatus,
  { label: string; icon: React.ReactNode; badgeClass: string; textClass: string }
> = {
  done: {
    label: '已完成',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />,
    badgeClass: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    textClass: 'text-zinc-700 dark:text-zinc-300',
  },
  in_progress: {
    label: '进行中',
    icon: <Clock className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />,
    badgeClass: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    textClass: 'text-zinc-900 dark:text-zinc-100 font-medium',
  },
  blocked: {
    label: '阻塞',
    icon: <AlertOctagon className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />,
    badgeClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
    textClass: 'text-rose-800 dark:text-rose-200 font-medium',
  },
  todo: {
    label: '待做',
    icon: <Circle className="w-3.5 h-3.5 text-zinc-400 shrink-0 mt-0.5" />,
    badgeClass: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-400',
    textClass: 'text-zinc-500 dark:text-zinc-400',
  },
};

export function ProjectMapCard({ project, onRefreshAll, onError }: Props) {
  const [payload, setPayload] = useState<ProjectMapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [showRaw, setShowRaw] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [initLocation, setInitLocation] = useState<'root' | 'dot_ai'>('root');
  const [confirmInit, setConfirmInit] = useState(false);
  const [initializing, setInitializing] = useState(false);

  const loadMap = async () => {
    try {
      const res = await api.getProjectMap(project.id);
      setPayload(res);
    } catch {
      // fallback to DTO snapshot
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setShowRaw(false);
    setConfirmInit(false);
    setLoading(true);
    void loadMap();
  }, [project.id, project.projectMap?.hash, project.updatedAt]);

  const map = payload?.map ?? project.projectMap;

  const flashCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } else {
      onError('复制到剪贴板失败');
    }
  };

  const handleInit = async () => {
    if (!confirmInit) {
      setConfirmInit(true);
      setTimeout(() => setConfirmInit(false), 4500);
      return;
    }
    setInitializing(true);
    try {
      await api.initProjectMap(project.id, { location: initLocation });
      setConfirmInit(false);
      await loadMap();
      await onRefreshAll();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setInitializing(false);
    }
  };

  if (loading && !map) {
    return null;
  }

  // Empty state: this monitored project does not have its own PROJECT_MAP.md yet
  if (!map?.exists) {
    return (
      <section className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/40 p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-zinc-800 dark:text-zinc-100">
              <MapIcon className="w-4 h-4 text-indigo-500" />
              项目地图（PROJECT_MAP.md）
              <span className="rounded-full bg-zinc-200/80 dark:bg-zinc-800 px-2 py-0.5 text-[10px] font-normal text-zinc-500 dark:text-zinc-400">
                尚未建立
              </span>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              在当前项目目录中放一份 <code className="font-mono text-[11px]">PROJECT_MAP.md</code>（由在该项目干活的 AI 每次收尾更新），AI-Center 会自动监听解析并展示模块进展、卡点与演变时间线。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {payload?.initPrompt && (
              <button
                type="button"
                onClick={() => void flashCopy('prompt', payload.initPrompt)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 text-xs font-medium transition cursor-pointer"
              >
                {copiedKey === 'prompt' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    已复制提示词
                  </>
                ) : (
                  <>
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    复制给 AI 生成地图
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              disabled={initializing || project.pathState === 'missing'}
              onClick={() => void handleInit()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer disabled:opacity-40 ${
                confirmInit
                  ? 'bg-amber-600 text-white'
                  : 'border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800'
              }`}
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              {initializing
                ? '创建中…'
                : confirmInit
                  ? `再次点击确认写入 ${initLocation === 'dot_ai' ? '.ai/PROJECT_MAP.md' : 'PROJECT_MAP.md'}`
                  : '创建初始模板'}
            </button>
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={initLocation === 'dot_ai'}
              onChange={(e) => {
                setInitLocation(e.target.checked ? 'dot_ai' : 'root');
                setConfirmInit(false);
              }}
            />
            放到 <code className="font-mono">.ai/PROJECT_MAP.md</code>
          </label>
        </div>
      </section>
    );
  }

  const progress = map.progress ?? 0;
  const progressBarColor =
    map.counts.blocked > 0
      ? 'bg-rose-500'
      : progress >= 100
        ? 'bg-emerald-500'
        : 'bg-indigo-500';

  return (
    <section className="rounded-2xl border border-indigo-200/80 dark:border-indigo-500/30 bg-white dark:bg-zinc-900/75 p-4 space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MapIcon className="w-4 h-4 text-indigo-500 shrink-0" />
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">项目地图</h3>
          <code className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300">
            {map.file ?? 'PROJECT_MAP.md'}
          </code>
          {(map.mtimeMs || map.updatedAtText) && (
            <span className="text-[11px] text-zinc-400">
              {map.mtimeMs ? `更新于 ${formatRelativeTime(map.mtimeMs)}` : map.updatedAtText}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {payload?.initPrompt && (
            <button
              type="button"
              onClick={() => void flashCopy('refresh-prompt', payload.initPrompt)}
              title="复制规范提示词发给 AI 更新该项目的 PROJECT_MAP.md"
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[11px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              {copiedKey === 'refresh-prompt' ? (
                <>
                  <Check className="w-3 h-3 text-emerald-500" />
                  已复制
                </>
              ) : (
                <>
                  <ClipboardCopy className="w-3 h-3" />
                  复制更新提示
                </>
              )}
            </button>
          )}
          {payload?.raw && (
            <button
              type="button"
              onClick={() => setShowRaw((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[11px] text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <FileText className="w-3 h-3" />
              {showRaw ? '收起原文' : '原文'}
            </button>
          )}
        </div>
      </div>

      {/* Progress summary bar */}
      {(map.progress !== null || map.counts.total > 0) && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {map.counts.total > 0 && (
                <>
                  <span className="rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 font-medium">
                    已完成 {map.counts.done}
                  </span>
                  {map.counts.inProgress > 0 && (
                    <span className="rounded-full bg-blue-500/12 text-blue-700 dark:text-blue-300 px-2 py-0.5 font-medium">
                      进行中 {map.counts.inProgress}
                    </span>
                  )}
                  {map.counts.blocked > 0 && (
                    <span className="rounded-full bg-rose-500/12 text-rose-700 dark:text-rose-300 px-2 py-0.5 font-medium">
                      阻塞 {map.counts.blocked}
                    </span>
                  )}
                  {map.counts.todo > 0 && (
                    <span className="rounded-full bg-zinc-500/12 text-zinc-600 dark:text-zinc-400 px-2 py-0.5">
                      待做 {map.counts.todo}
                    </span>
                  )}
                </>
              )}
            </div>
            {map.progress !== null && (
              <span className="font-mono font-semibold text-zinc-700 dark:text-zinc-200">
                {progress}%
              </span>
            )}
          </div>
          <div className="h-2 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${progressBarColor}`}
              style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
            />
          </div>
        </div>
      )}

      {/* Focus + overview */}
      {(map.focus || map.overview) && (
        <div className="rounded-xl bg-indigo-50/60 dark:bg-indigo-500/[0.08] border border-indigo-200/60 dark:border-indigo-500/20 px-3.5 py-2.5 space-y-1">
          {map.focus && (
            <div className="flex items-start gap-1.5 text-xs font-medium text-indigo-900 dark:text-indigo-200">
              <Target className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <span>当前聚焦：{map.focus}</span>
            </div>
          )}
          {map.overview && (
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {map.overview}
            </p>
          )}
        </div>
      )}

      {/* Explicit blockers */}
      {map.blockers.length > 0 && (
        <div className="rounded-xl border border-rose-200/80 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/[0.08] px-3.5 py-2.5 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            当前阻塞 / 卡点
          </div>
          <ul className="space-y-1 text-xs text-rose-900 dark:text-rose-200 list-disc pl-4">
            {map.blockers.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Module list */}
      {map.modules.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            模块进展（{map.counts.done}/{map.counts.total}）
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800/80 rounded-xl border border-zinc-200/70 dark:border-zinc-800 overflow-hidden">
            {map.modules.map((mod, idx) => {
              const meta = MODULE_STATUS_META[mod.status];
              return (
                <div
                  key={`${mod.name}-${idx}`}
                  className="flex items-start justify-between gap-2.5 px-3 py-2 bg-zinc-50/40 dark:bg-zinc-950/30 text-xs"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    {meta.icon}
                    <div className="min-w-0">
                      <span className={meta.textClass}>{mod.name}</span>
                      {mod.detail && (
                        <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                          {mod.detail}
                        </span>
                      )}
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] shrink-0 ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Next steps & key decisions */}
      {(map.nextSteps.length > 0 || map.decisions.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {map.nextSteps.length > 0 && (
            <div className="rounded-xl bg-zinc-50/70 dark:bg-zinc-950/40 border border-zinc-200/60 dark:border-zinc-800 p-3 space-y-1.5">
              <div className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                下一步行动
              </div>
              <ol className="space-y-1 text-xs text-zinc-600 dark:text-zinc-300 list-decimal pl-4">
                {map.nextSteps.map((step, i) => (
                  <li key={i} className="leading-relaxed">
                    {step}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {map.decisions.length > 0 && (
            <div className="rounded-xl bg-amber-50/50 dark:bg-amber-500/[0.06] border border-amber-200/60 dark:border-amber-500/20 p-3 space-y-1.5">
              <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                关键决策 / 避坑
              </div>
              <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300 list-disc pl-4">
                {map.decisions.map((d, i) => (
                  <li key={i} className="leading-relaxed">
                    {d}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Optional raw markdown preview */}
      {showRaw && payload?.raw && (
        <pre className="max-h-72 overflow-auto rounded-xl border border-zinc-200/80 dark:border-zinc-700 bg-zinc-950 text-zinc-100 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
          {payload.raw}
        </pre>
      )}
    </section>
  );
}
