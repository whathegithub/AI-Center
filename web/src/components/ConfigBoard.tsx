import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  ClipboardList,
  Copy,
  ExternalLink,
  FolderOpen,
  Info,
  KeyRound,
  ListChecks,
  ListTodo,
  Loader2,
  NotebookPen,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  api,
  formatDateTime,
  isSafeHttpUrl,
  type ConfigBoardItem,
  type ConfigBoardManualItem,
  type ConfigBoardManualItemInput,
  type ConfigBoardPayload,
  type ConfigBoardSection,
  type ConfigBoardTone,
} from '../api';

export interface ConfigBoardProps {
  projectId: string;
  refreshTick: number;
  onChanged?: () => void;
  onOpenRun?: () => void;
  onOpenReadme?: () => void;
}

interface ManualForm {
  label: string;
  value: string;
  note: string;
}

interface CopyFeedback {
  id: string;
  ok: boolean;
}

const EMPTY_MANUAL_FORM: ManualForm = { label: '', value: '', note: '' };
const MANUAL_ITEM_LIMIT = 60;

const EXPECTED_SECTIONS: Array<{
  id: string;
  title: string;
  description: string;
  emptyText: string;
}> = [
  {
    id: 'start',
    title: '启动与运行',
    description: '启动入口、预览地址与当前运行状态',
    emptyText: '暂未识别到启动方式，可在「运行与日志」里手动填写启动命令。',
  },
  {
    id: 'commands',
    title: '常用命令',
    description: '安装、开发、构建、测试等常用命令',
    emptyText: '暂未识别到常用命令，可以在 README 或 package.json 的 scripts 里补充。',
  },
  {
    id: 'env',
    title: '环境变量',
    description: '需要配置的环境变量（只列键名，不展示具体值）',
    emptyText: '没有发现需要配置的环境变量。',
  },
  {
    id: 'integrations',
    title: '接入与外部服务',
    description: '外部服务、MCP 配置、仓库与部署入口',
    emptyText: '暂未识别到外部服务或仓库接入信息。',
  },
  {
    id: 'toolchain',
    title: '工具链与设备',
    description: '运行时版本、包管理器与设备依赖',
    emptyText: '暂未识别到运行时、包管理器或设备依赖。',
  },
  {
    id: 'files',
    title: '配置文件与目录',
    description: '值得关注的关键配置文件、目录与入口',
    emptyText: '暂未发现需要关注的关键配置文件或目录。',
  },
];

const SECTION_ICON: Record<string, { icon: LucideIcon; iconClass: string }> = {
  start: { icon: Rocket, iconClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  commands: { icon: Terminal, iconClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' },
  env: { icon: KeyRound, iconClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  integrations: { icon: Plug, iconClass: 'bg-violet-500/10 text-violet-600 dark:text-violet-400' },
  toolchain: { icon: Wrench, iconClass: 'bg-teal-500/10 text-teal-600 dark:text-teal-400' },
  files: { icon: FolderOpen, iconClass: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300' },
};

const DEFAULT_SECTION_ICON: { icon: LucideIcon; iconClass: string } = {
  icon: ClipboardList,
  iconClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
};

const TONE_META: Record<
  ConfigBoardTone,
  { icon: LucideIcon; iconClass: string; rowClass: string; label: string }
> = {
  ready: {
    icon: CheckCircle2,
    iconClass: 'text-emerald-500 dark:text-emerald-400',
    rowClass: '',
    label: '就绪',
  },
  todo: {
    icon: CircleDashed,
    iconClass: 'text-amber-500 dark:text-amber-400',
    rowClass: 'bg-amber-50/40 dark:bg-amber-500/[0.035]',
    label: '待处理',
  },
  warn: {
    icon: AlertTriangle,
    iconClass: 'text-rose-500 dark:text-rose-400',
    rowClass: 'bg-rose-50/40 dark:bg-rose-500/[0.035]',
    label: '提醒',
  },
  info: {
    icon: Info,
    iconClass: 'text-zinc-400 dark:text-zinc-500',
    rowClass: '',
    label: '参考',
  },
};

const TONE_ORDER: ConfigBoardTone[] = ['ready', 'todo', 'warn', 'info'];

function normalizeSections(sections: ConfigBoardSection[]): ConfigBoardSection[] {
  const byId = new Map(sections.map((section) => [section.id, section]));
  const ordered: ConfigBoardSection[] = [];
  for (const def of EXPECTED_SECTIONS) {
    const found = byId.get(def.id);
    if (found) {
      ordered.push(found);
      byId.delete(def.id);
    } else {
      ordered.push({
        id: def.id,
        title: def.title,
        description: def.description,
        items: [],
        emptyText: def.emptyText,
      });
    }
  }
  for (const extra of sections) {
    if (byId.has(extra.id)) ordered.push(extra);
  }
  return ordered;
}

function countTones(sections: ConfigBoardSection[]): ConfigBoardPayload['counts'] {
  const counts: ConfigBoardPayload['counts'] = { ready: 0, todo: 0, warn: 0, info: 0 };
  for (const section of sections) {
    for (const item of section.items) counts[item.tone] += 1;
  }
  return counts;
}

function defaultCollapsed(section: ConfigBoardSection): boolean {
  return section.items.length > 7 && (section.id === 'commands' || section.id === 'files');
}

/** Heuristic for values that were not flagged `code` by the server but read like code. */
function looksLikeCode(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (v.includes('\n')) return true;
  if (/^(?:\.{0,2}\/|~\/|[A-Za-z]:[\\/])/.test(v)) return true; // paths
  if (/^https?:\/\//i.test(v)) return false; // URLs read fine as plain text
  if (
    /^(?:npm|pnpm|yarn|bun|npx|node|deno|python|python3|pip|uv|poetry|docker|git|make|curl|wget|bash|sh|cd|export|sudo)\b/.test(
      v,
    )
  ) {
    return true;
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(v)) return true; // ENV_KEY
  if (/^[A-Za-z_][\w.]*\s*=/.test(v)) return true; // KEY=value
  if (/^\{.*\}$/.test(v) || /^\[.*\]$/.test(v)) return true; // inline JSON
  if (/^[\w.@/-]+\.(?:sh|bash|zsh|mjs|cjs|js|ts|tsx|py|json|ya?ml|toml|ini|conf|env|md)$/i.test(v)) {
    return true;
  }
  return false;
}

function toManualInput(item: ConfigBoardManualItem): ConfigBoardManualItemInput {
  return { id: item.id, label: item.label, value: item.value, note: item.note ?? null, done: item.done };
}

function newManualId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return '请求失败，请稍后重试';
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path (e.g. non-secure context)
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-1000px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function BoardSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="正在加载配置看板">
      <div className="animate-pulse rounded-2xl border border-zinc-200/80 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-900/40 sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-xl bg-zinc-200 dark:bg-zinc-800" />
            <div className="space-y-1.5">
              <div className="h-3.5 w-20 rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="h-2.5 w-52 max-w-full rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
            </div>
          </div>
          <div className="h-7 w-20 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
        </div>
        <div className="mt-4 flex flex-wrap gap-1.5">
          {[64, 92, 58, 88].map((w, i) => (
            <div key={i} className="h-6 rounded-full bg-zinc-200/80 dark:bg-zinc-800/80" style={{ width: w }} />
          ))}
        </div>
      </div>
      {[0, 1].map((block) => (
        <div
          key={block}
          className="animate-pulse rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
        >
          <div className="flex items-center gap-3">
            <div className="h-7 w-7 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
            <div className="space-y-1.5">
              <div className="h-3.5 w-24 rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="h-2.5 w-40 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
            </div>
            <div className="ml-auto h-4 w-4 rounded bg-zinc-200/70 dark:bg-zinc-800/70" />
          </div>
          <div className="mt-4 space-y-3 border-t border-zinc-100 pt-3 dark:border-zinc-800/70">
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-start gap-2.5">
                <div className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full bg-zinc-200 dark:bg-zinc-800" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="h-3 w-28 rounded bg-zinc-200 dark:bg-zinc-800" />
                  <div className="h-6 w-4/5 rounded-lg bg-zinc-100 dark:bg-zinc-800/70" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      <span className="sr-only">正在检测项目配置…</span>
    </div>
  );
}

function InlineError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2.5 rounded-xl border border-red-200/80 bg-red-50/70 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/[0.08] dark:text-red-300"
    >
      <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words">加载失败：{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-red-300/70 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-red-700 transition-colors hover:bg-white dark:border-red-500/40 dark:bg-transparent dark:text-red-300 dark:hover:bg-red-500/10"
      >
        <RefreshCw className="h-3 w-3" aria-hidden="true" />
        重试
      </button>
    </div>
  );
}

interface AutoSectionCardProps {
  section: ConfigBoardSection;
  collapsed: boolean;
  onToggle: () => void;
  idPrefix: string;
  copyFeedback: CopyFeedback | null;
  onCopy: (id: string, text: string) => void;
  onOpenRun?: () => void;
}

function AutoSectionCard({
  section,
  collapsed,
  onToggle,
  idPrefix,
  copyFeedback,
  onCopy,
  onOpenRun,
}: AutoSectionCardProps) {
  const iconMeta = SECTION_ICON[section.id] ?? DEFAULT_SECTION_ICON;
  const Icon = iconMeta.icon;
  const bodyId = `${idPrefix}-section-${section.id}`;
  const titleId = `${bodyId}-title`;
  const pending = section.items.filter((it) => it.tone === 'todo' || it.tone === 'warn').length;

  return (
    <section
      aria-labelledby={titleId}
      className="overflow-hidden rounded-2xl border border-zinc-200/80 bg-white dark:border-zinc-800 dark:bg-zinc-900/60"
    >
      <h3 id={titleId} className="m-0">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50/80 dark:hover:bg-zinc-800/30"
        >
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${iconMeta.iconClass}`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{section.title}</span>
              <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                {section.items.length}
              </span>
              {pending > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  {pending} 项待处理
                </span>
              )}
            </span>
            {section.description && (
              <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {section.description}
              </span>
            )}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform duration-200 ${
              collapsed ? '-rotate-90' : ''
            }`}
            aria-hidden="true"
          />
        </button>
      </h3>
      {!collapsed && (
        <div id={bodyId} className="border-t border-zinc-100 dark:border-zinc-800/80">
          {section.items.length === 0 ? (
            <div className="px-4 py-4">
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-zinc-200 bg-zinc-50/60 px-4 py-4 text-center dark:border-zinc-800 dark:bg-zinc-950/30">
                <p className="text-[11.5px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {section.emptyText || '暂无自动检测结果。'}
                </p>
                {section.id === 'start' && onOpenRun && (
                  <button
                    type="button"
                    onClick={onOpenRun}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    去「运行与日志」设置
                  </button>
                )}
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
              {section.items.map((item) => (
                <ConfigItemRow
                  key={item.id}
                  item={item}
                  copyFeedback={copyFeedback}
                  onCopy={onCopy}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

interface ConfigItemRowProps {
  item: ConfigBoardItem;
  copyFeedback: CopyFeedback | null;
  onCopy: (id: string, text: string) => void;
}

function ConfigItemRow({ item, copyFeedback, onCopy }: ConfigItemRowProps) {
  const tone = TONE_META[item.tone] ?? TONE_META.info;
  const ToneIcon = tone.icon;
  const value = item.value;
  const hasValue = value !== null && value !== '';
  const multiline = hasValue && value.includes('\n');
  const asCode = hasValue && (item.code || multiline || looksLikeCode(value));
  const canCopy = item.copyable || hasValue;
  const copyText = value ?? item.label;
  const copyId = `auto:${item.id}`;
  const copied = copyFeedback?.id === copyId ? copyFeedback : null;
  const isUrl = hasValue && /^https?:\/\//i.test(value);

  return (
    <li
      className={`flex items-start gap-2.5 px-4 py-2.5 transition-colors ${tone.rowClass}`}
    >
      <ToneIcon
        className={`mt-[3px] h-3.5 w-3.5 shrink-0 ${tone.iconClass}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="break-words text-[13px] font-medium leading-5 text-zinc-800 dark:text-zinc-100">
            {item.label}
          </span>
          {hasValue && !asCode && (
            <span
              className={`text-xs leading-5 text-zinc-600 dark:text-zinc-300 ${
                isUrl ? 'break-all' : 'break-words'
              }`}
            >
              {value}
            </span>
          )}
        </div>
        {hasValue && asCode && multiline && (
          <pre
            tabIndex={0}
            aria-label={`${item.label}，可滚动代码块`}
            className="max-h-60 overflow-auto overscroll-contain whitespace-pre rounded-lg border border-zinc-200/80 bg-zinc-50 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-zinc-700 dark:border-zinc-700/60 dark:bg-zinc-950/60 dark:text-zinc-300"
          >
            {value}
          </pre>
        )}
        {hasValue && asCode && !multiline && (
          <code className="block whitespace-pre-wrap break-all rounded-lg border border-zinc-200/80 bg-zinc-50 px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed text-zinc-700 dark:border-zinc-700/60 dark:bg-zinc-950/60 dark:text-zinc-300">
            {value}
          </code>
        )}
        {item.detail && (
          <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {item.detail}
          </p>
        )}
      </div>
      {(canCopy || item.href) && (
        <div className="-mr-1 flex shrink-0 items-center gap-0.5">
          {canCopy && (
            <button
              type="button"
              onClick={() => onCopy(copyId, copyText)}
              title={
                copied
                  ? copied.ok
                    ? '已复制'
                    : '复制失败，请手动选择文本'
                  : `复制「${item.label}」`
              }
              aria-label={
                copied
                  ? copied.ok
                    ? `已复制「${item.label}」`
                    : `复制「${item.label}」失败`
                  : `复制「${item.label}」`
              }
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              {copied ? (
                copied.ok ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                ) : (
                  <X className="h-3.5 w-3.5 text-red-500" aria-hidden="true" />
                )
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {item.href && isSafeHttpUrl(item.href) && (
            <a
              href={item.href}
              target="_blank"
              rel="noreferrer"
              title={`打开「${item.label}」链接`}
              aria-label={`在新窗口打开「${item.label}」链接`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </li>
  );
}

export function ConfigBoard({
  projectId,
  refreshTick,
  onChanged,
  onOpenRun,
  onOpenReadme,
}: ConfigBoardProps) {
  const idPrefix = useId();

  const [boardState, setBoardState] = useState<ConfigBoardPayload | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [error, setError] = useState<{ projectId: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const requestSeqRef = useRef(0);
  const loadedForRef = useRef<string | null>(null);
  const projectIdRef = useRef(projectId);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [manualForm, setManualForm] = useState<ManualForm>(EMPTY_MANUAL_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [manualFlash, setManualFlash] = useState<string | null>(null);
  const manualFlashTimerRef = useRef<number | null>(null);

  const [noteDraft, setNoteDraft] = useState('');
  const noteDraftRef = useRef('');
  const [noteDirty, setNoteDirty] = useState(false);
  const noteDirtyRef = useRef(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteSaved, setNoteSaved] = useState(false);
  const noteSavedTimerRef = useRef<number | null>(null);

  const formRef = useRef<HTMLFormElement | null>(null);
  const labelInputRef = useRef<HTMLInputElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const manualRef = useRef<HTMLElement | null>(null);

  const board = loadedFor === projectId ? boardState : null;
  const errorMessage = error && error.projectId === projectId ? error.message : null;
  const sections = board ? normalizeSections(board.sections ?? []) : [];
  const manualItems = board?.manual?.items ?? [];
  const savedNote = board?.manual?.note ?? '';
  const counts = board ? board.counts ?? countTones(sections) : null;
  const autoItemCount = sections.reduce((sum, section) => sum + section.items.length, 0);
  const manualDone = manualItems.filter((item) => item.done).length;
  const manualTotal = manualItems.length;
  const hasManualDraft =
    manualForm.label !== '' || manualForm.value !== '' || manualForm.note !== '';
  const noteId = `${idPrefix}-board-note`;
  const manualTitleId = `${idPrefix}-manual-title`;

  const retry = () => setReloadKey((key) => key + 1);

  // Reset all per-project UI state when switching projects. Declared before the
  // fetch effect so refs are cleared before the new request is issued.
  useEffect(() => {
    projectIdRef.current = projectId;
    requestSeqRef.current += 1;
    loadedForRef.current = null;
    setBoardState(null);
    setLoadedFor(null);
    setError(null);
    setRefreshing(false);
    setCollapsed({});
    setCopyFeedback(null);
    setManualForm(EMPTY_MANUAL_FORM);
    setEditingId(null);
    setFormError(null);
    setManualError(null);
    setBusy(null);
    setConfirmDeleteId(null);
    setManualFlash(null);
    setNoteDraft('');
    noteDraftRef.current = '';
    setNoteDirty(false);
    noteDirtyRef.current = false;
    setNoteError(null);
    setNoteSaved(false);
    if (copyTimerRef.current) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (manualFlashTimerRef.current) {
      window.clearTimeout(manualFlashTimerRef.current);
      manualFlashTimerRef.current = null;
    }
    if (noteSavedTimerRef.current) {
      window.clearTimeout(noteSavedTimerRef.current);
      noteSavedTimerRef.current = null;
    }
  }, [projectId]);

  // Fetch on mount, project change, SSE tick, or explicit retry/refresh.
  // A cancelled flag plus a request sequence number keep stale responses out.
  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeqRef.current;
    const isInitial = loadedForRef.current !== projectId;
    if (isInitial) {
      setRefreshing(false);
    } else {
      setRefreshing(true);
    }
    setError(null);

    void (async () => {
      try {
        const res = await api.getConfigBoard(projectId);
        if (cancelled || requestSeqRef.current !== seq) return;
        loadedForRef.current = projectId;
        setBoardState(res);
        setLoadedFor(projectId);
        setError(null);
        setRefreshing(false);
        if (!noteDirtyRef.current) {
          noteDraftRef.current = res.manual?.note ?? '';
          setNoteDraft(res.manual?.note ?? '');
        }
      } catch (err) {
        if (cancelled || requestSeqRef.current !== seq) return;
        setRefreshing(false);
        setError({ projectId, message: errorText(err) });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId, refreshTick, reloadKey]);

  // Auto-dismiss the inline delete confirmation after a few seconds.
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);

  // Drop the edit/confirm state if a refresh removed the referenced item.
  useEffect(() => {
    if (!board) return;
    if (editingId && !manualItems.some((item) => item.id === editingId)) {
      setEditingId(null);
      setManualForm(EMPTY_MANUAL_FORM);
      setFormError(null);
    }
    if (confirmDeleteId && !manualItems.some((item) => item.id === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, editingId, confirmDeleteId]);

  // Clear feedback timers on unmount.
  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      if (manualFlashTimerRef.current) window.clearTimeout(manualFlashTimerRef.current);
      if (noteSavedTimerRef.current) window.clearTimeout(noteSavedTimerRef.current);
    };
  }, []);

  // Grow the notes textarea with its content (capped) so saved notes are fully
  // readable on narrow screens instead of being clipped by a fixed row count.
  useEffect(() => {
    const el = noteTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.max(96, Math.min(el.scrollHeight, 320));
    el.style.height = `${next}px`;
  }, [noteDraft]);

  const sectionCollapsed = (section: ConfigBoardSection) =>
    collapsed[section.id] ?? defaultCollapsed(section);
  const allSectionsOpen =
    sections.length > 0 && sections.every((section) => !sectionCollapsed(section));

  const toggleSection = (section: ConfigBoardSection) => {
    setCollapsed((prev) => ({
      ...prev,
      [section.id]: !(prev[section.id] ?? defaultCollapsed(section)),
    }));
  };

  const toggleAllSections = () => {
    const next: Record<string, boolean> = {};
    for (const section of sections) next[section.id] = allSectionsOpen;
    setCollapsed(next);
  };

  const handleCopy = async (id: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    setCopyFeedback({ id, ok });
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopyFeedback(null);
      copyTimerRef.current = null;
    }, 1500);
  };

  const flashManual = (message: string) => {
    setManualFlash(message);
    if (manualFlashTimerRef.current) window.clearTimeout(manualFlashTimerRef.current);
    manualFlashTimerRef.current = window.setTimeout(() => {
      setManualFlash(null);
      manualFlashTimerRef.current = null;
    }, 2400);
  };

  /**
   * Apply a successful save response. Bumping the request sequence invalidates
   * any fetch that was already in flight so a stale GET cannot overwrite it.
   */
  const applyServerBoard = (res: ConfigBoardPayload) => {
    requestSeqRef.current += 1;
    loadedForRef.current = projectId;
    setBoardState(res);
    setLoadedFor(projectId);
    setError(null);
    setRefreshing(false);
    if (!noteDirtyRef.current) {
      noteDraftRef.current = res.manual?.note ?? '';
      setNoteDraft(res.manual?.note ?? '');
    }
  };

  const handleNoteChange = (value: string) => {
    noteDraftRef.current = value;
    setNoteDraft(value);
    const dirty = value !== savedNote;
    noteDirtyRef.current = dirty;
    setNoteDirty(dirty);
    setNoteError(null);
    if (noteSaved) setNoteSaved(false);
    if (noteSavedTimerRef.current) {
      window.clearTimeout(noteSavedTimerRef.current);
      noteSavedTimerRef.current = null;
    }
  };

  const resetNoteDraft = () => {
    noteDraftRef.current = savedNote;
    setNoteDraft(savedNote);
    noteDirtyRef.current = false;
    setNoteDirty(false);
    setNoteError(null);
    setNoteSaved(false);
  };

  const handleSaveNote = async () => {
    if (!board || busy) return;
    const submitted = noteDraftRef.current;
    if (submitted === savedNote) return;
    const pid = projectId;
    setNoteError(null);
    setNoteSaved(false);
    setBusy('note');
    try {
      const res = await api.saveConfigBoard(pid, { note: submitted });
      if (projectIdRef.current !== pid) return;
      const unchanged = noteDraftRef.current === submitted;
      if (unchanged) {
        noteDirtyRef.current = false;
        setNoteDirty(false);
      }
      applyServerBoard(res);
      if (unchanged) {
        setNoteSaved(true);
        if (noteSavedTimerRef.current) window.clearTimeout(noteSavedTimerRef.current);
        noteSavedTimerRef.current = window.setTimeout(() => {
          setNoteSaved(false);
          noteSavedTimerRef.current = null;
        }, 2500);
      }
      onChanged?.();
    } catch (err) {
      if (projectIdRef.current === pid) setNoteError(`保存备注失败：${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleToggleManual = async (item: ConfigBoardManualItem) => {
    if (!board || busy) return;
    const pid = projectId;
    const items = manualItems.map((it) => ({
      ...toManualInput(it),
      done: it.id === item.id ? !it.done : it.done,
    }));
    setManualError(null);
    setBusy(`toggle:${item.id}`);
    try {
      const res = await api.saveConfigBoard(pid, { items });
      if (projectIdRef.current !== pid) return;
      applyServerBoard(res);
      onChanged?.();
    } catch (err) {
      if (projectIdRef.current === pid) {
        setManualError(`更新「${item.label}」失败：${errorText(err)}`);
      }
    } finally {
      setBusy(null);
    }
  };

  const startEditManual = (item: ConfigBoardManualItem) => {
    setEditingId(item.id);
    setManualForm({ label: item.label, value: item.value, note: item.note ?? '' });
    setFormError(null);
    setManualError(null);
    setConfirmDeleteId(null);
    window.requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      labelInputRef.current?.focus({ preventScroll: true });
    });
  };

  const resetManualForm = () => {
    setEditingId(null);
    setManualForm(EMPTY_MANUAL_FORM);
    setFormError(null);
  };

  const handleSubmitManual = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!board || busy) return;
    const label = manualForm.label.trim();
    const value = manualForm.value.trim();
    const note = manualForm.note.trim();
    if (!label) {
      setFormError('请填写配置名称。');
      labelInputRef.current?.focus();
      return;
    }
    if (!editingId && manualTotal >= MANUAL_ITEM_LIMIT) {
      setFormError(`最多只能添加 ${MANUAL_ITEM_LIMIT} 条补充配置，请先删除或编辑已有条目。`);
      return;
    }

    const pid = projectId;
    const editing = editingId;
    const nextInputs: ConfigBoardManualItemInput[] = manualItems.map(toManualInput);
    if (editing) {
      const existing = manualItems.find((it) => it.id === editing);
      const patch: ConfigBoardManualItemInput = {
        id: editing,
        label,
        value,
        note: note || null,
        done: existing?.done ?? false,
      };
      const idx = nextInputs.findIndex((it) => it.id === editing);
      if (idx >= 0) nextInputs[idx] = patch;
      else nextInputs.push(patch);
    } else {
      nextInputs.push({
        id: newManualId(),
        label,
        value,
        note: note || null,
        done: false,
      });
    }

    setFormError(null);
    setManualError(null);
    setBusy('form');
    try {
      const res = await api.saveConfigBoard(pid, { items: nextInputs });
      if (projectIdRef.current !== pid) return;
      applyServerBoard(res);
      setEditingId(null);
      setManualForm(EMPTY_MANUAL_FORM);
      flashManual(editing ? '修改已保存' : '已添加补充配置');
      onChanged?.();
    } catch (err) {
      if (projectIdRef.current === pid) setFormError(`保存失败：${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteManual = async (item: ConfigBoardManualItem) => {
    if (!board || busy) return;
    const pid = projectId;
    const editing = editingId;
    const items = manualItems.filter((it) => it.id !== item.id).map(toManualInput);
    setManualError(null);
    setBusy(`delete:${item.id}`);
    try {
      const res = await api.saveConfigBoard(pid, { items });
      if (projectIdRef.current !== pid) return;
      applyServerBoard(res);
      setConfirmDeleteId(null);
      if (editing === item.id) {
        setEditingId(null);
        setManualForm(EMPTY_MANUAL_FORM);
        setFormError(null);
      }
      flashManual('已删除该配置');
      onChanged?.();
    } catch (err) {
      if (projectIdRef.current === pid) {
        setManualError(`删除「${item.label}」失败：${errorText(err)}`);
      }
    } finally {
      setBusy(null);
    }
  };

  if (!board) {
    if (errorMessage) {
      return (
        <div className="space-y-4">
          <InlineError message={errorMessage} onRetry={retry} />
        </div>
      );
    }
    return <BoardSkeleton />;
  }

  const pendingCount = counts ? counts.todo + counts.warn : 0;
  const manualPending = Math.max(0, manualTotal - manualDone);

  return (
    <div className="space-y-4" aria-busy={refreshing}>
      {/* Summary banner */}
      <section
        aria-label="配置看板概览"
        className="rounded-2xl border border-zinc-200/80 bg-gradient-to-br from-indigo-50/80 via-white to-emerald-50/50 px-4 py-4 dark:border-zinc-800 dark:from-indigo-500/[0.09] dark:via-zinc-900 dark:to-emerald-500/[0.05] sm:px-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-center gap-2.5 sm:flex-1">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-zinc-100 shadow-xs dark:bg-zinc-100 dark:text-zinc-900">
              <ClipboardList className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold leading-5 text-zinc-900 dark:text-zinc-100">
                配置看板
              </h3>
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                把启动方式、环境变量、接入与本地配置分区列清；漏掉的步骤可以在下方「补充配置」里补上。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
            {onOpenRun && (
              <button
                type="button"
                onClick={onOpenRun}
                title="切换到运行与日志"
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-200/80 bg-white/70 px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-white dark:border-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Play className="h-3 w-3" aria-hidden="true" />
                运行与日志
              </button>
            )}
            {onOpenReadme && (
              <button
                type="button"
                onClick={onOpenReadme}
                title="查看项目说明书"
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-zinc-200/80 bg-white/70 px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-white dark:border-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <BookOpen className="h-3 w-3" aria-hidden="true" />
                说明书
              </button>
            )}
            <button
              type="button"
              onClick={retry}
              disabled={refreshing}
              title="重新检测项目配置"
              aria-label="重新检测项目配置"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              {refreshing ? '检测中…' : '重新检测'}
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span
            title="自动检测项中标记为「就绪」的数量；手动补充项另计"
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:text-emerald-300"
          >
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            自动检测通过 {counts?.ready ?? 0}
          </span>
          {pendingCount > 0 ? (
            <span
              title={`待处理 ${counts?.todo ?? 0} 项 · 提醒 ${counts?.warn ?? 0} 项`}
              aria-label={`待处理 ${counts?.todo ?? 0} 项，提醒 ${counts?.warn ?? 0} 项`}
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:text-amber-300"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {pendingCount} 项待处理/提醒
            </span>
          ) : null}
          {(counts?.info ?? 0) > 0 && (
            <span
              title="仅供参考的信息，不算待处理"
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-100/70 px-2.5 py-1 text-[11px] font-medium text-zinc-600 dark:border-zinc-700/70 dark:bg-zinc-800/60 dark:text-zinc-300"
            >
              <Info className="h-3 w-3" aria-hidden="true" />
              参考信息 {counts?.info ?? 0}
            </span>
          )}
          <button
            type="button"
            onClick={() => manualRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            title="跳到「补充配置」"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-indigo-500/25 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-500/15 dark:border-indigo-500/30 dark:text-indigo-300"
          >
            <ListChecks className="h-3 w-3" aria-hidden="true" />
            补充配置 {manualDone}/{manualTotal}
          </button>
          {manualPending > 0 && (
            <span
              title="「补充配置」里还有未勾选的条目"
              className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 dark:border-amber-500/30 dark:text-amber-300"
            >
              <ListTodo className="h-3 w-3" aria-hidden="true" />
              手动项待办 {manualPending}
            </span>
          )}
          <span className="ml-auto inline-flex items-center gap-1 whitespace-nowrap text-[10px] text-zinc-400 dark:text-zinc-500">
            上次检测 {formatDateTime(board.generatedAt)}
          </span>
        </div>
      </section>

      {errorMessage && <InlineError message={errorMessage} onRetry={retry} />}

      {/* Auto-detected sections */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
          <Sparkles className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" aria-hidden="true" />
          自动检测 · {autoItemCount} 项
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="hidden items-center gap-x-2.5 text-[10px] text-zinc-400 dark:text-zinc-500 sm:inline-flex">
            {TONE_ORDER.map((tone) => {
              const meta = TONE_META[tone];
              const Icon = meta.icon;
              return (
                <span key={tone} className="inline-flex items-center gap-1">
                  <Icon className={`h-3 w-3 ${meta.iconClass}`} aria-hidden="true" />
                  {meta.label}
                </span>
              );
            })}
          </span>
          <button
            type="button"
            onClick={toggleAllSections}
            className="cursor-pointer text-[11px] font-medium text-zinc-500 underline-offset-2 transition-colors hover:text-zinc-800 hover:underline dark:text-zinc-400 dark:hover:text-zinc-200"
          >
            {allSectionsOpen ? '全部收起' : '全部展开'}
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {sections.map((section) => (
          <AutoSectionCard
            key={section.id}
            section={section}
            collapsed={sectionCollapsed(section)}
            onToggle={() => toggleSection(section)}
            idPrefix={idPrefix}
            copyFeedback={copyFeedback}
            onCopy={handleCopy}
            onOpenRun={onOpenRun}
          />
        ))}
      </div>

      {/* Manual checklist + notes */}
      <section
        ref={manualRef}
        aria-labelledby={manualTitleId}
        className="scroll-mt-4 rounded-2xl border border-dashed border-indigo-300/80 bg-indigo-50/40 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/[0.06] sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:text-indigo-300">
            <ListChecks className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3
                id={manualTitleId}
                className="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
              >
                补充配置
              </h3>
              <span className="rounded-full border border-indigo-500/20 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:text-indigo-300">
                仅本机保存
              </span>
              <span className="rounded-full bg-white/70 px-2 py-0.5 text-[10px] font-medium text-zinc-500 ring-1 ring-zinc-200/70 dark:bg-zinc-900/50 dark:text-zinc-400 dark:ring-zinc-700/60">
                已完成 {manualDone}/{manualTotal}
              </span>
              {manualFlash && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                  {manualFlash}
                </span>
              )}
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-zinc-600 dark:text-zinc-400">
              自动检测猜不到每个应用的全部步骤。把前置操作、密钥位置、踩坑记录补在这里，只保存在本机项目数据里。
            </p>
          </div>
        </div>

        {manualError && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-xl border border-red-200/80 bg-red-50/80 px-3 py-2 text-[11.5px] leading-relaxed text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
          >
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{manualError}</span>
            <button
              type="button"
              onClick={() => setManualError(null)}
              aria-label="关闭错误提示"
              className="-mr-0.5 -mt-0.5 cursor-pointer rounded p-0.5 text-red-400 hover:text-red-600 dark:hover:text-red-200"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        )}

        {manualItems.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-indigo-200/80 bg-white/50 px-4 py-5 text-center dark:border-indigo-500/20 dark:bg-zinc-900/30">
            <ListTodo className="mx-auto h-5 w-5 text-indigo-300 dark:text-indigo-400/70" aria-hidden="true" />
            <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">还没有补充配置</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400 dark:text-zinc-500">
              比如「先启动数据库」「密钥在 ~/.config/xxx」「首次运行先执行初始化脚本」——在下面添加第一条。
            </p>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-indigo-100/80 overflow-hidden rounded-xl border border-indigo-200/70 bg-white/75 dark:divide-indigo-500/10 dark:border-indigo-500/20 dark:bg-zinc-900/40">
            {manualItems.map((item) => {
              const isEditing = editingId === item.id;
              const isConfirming = confirmDeleteId === item.id;
              const toggleBusy = busy === `toggle:${item.id}`;
              const deleteBusy = busy === `delete:${item.id}`;
              const itemCopyId = `manual:${item.id}`;
              const copied = copyFeedback?.id === itemCopyId ? copyFeedback : null;
              return (
                <li
                  key={item.id}
                  className={`flex items-start gap-2.5 px-3 py-2.5 transition-colors ${
                    isEditing ? 'bg-indigo-50/70 dark:bg-indigo-500/[0.08]' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => void handleToggleManual(item)}
                    disabled={busy !== null}
                    aria-label={`${item.done ? '取消完成' : '标记完成'}：${item.label}`}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span
                        className={`break-words text-[13px] font-medium leading-5 ${
                          item.done
                            ? 'text-zinc-400 line-through dark:text-zinc-500'
                            : 'text-zinc-800 dark:text-zinc-100'
                        }`}
                      >
                        {item.label}
                      </span>
                      {toggleBusy && (
                        <Loader2 className="h-3 w-3 animate-spin text-indigo-500" aria-hidden="true" />
                      )}
                      {isEditing && (
                        <span className="rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                          编辑中
                        </span>
                      )}
                    </div>
                    {item.value !== '' && (
                      <div className="flex items-start gap-1.5">
                        <code
                          className={`min-w-0 flex-1 whitespace-pre-wrap break-all rounded-md bg-zinc-100/80 px-2 py-1 font-mono text-[11px] leading-relaxed text-zinc-600 dark:bg-zinc-800/70 dark:text-zinc-300 ${
                            item.done ? 'line-through decoration-zinc-400/60 opacity-80' : ''
                          }`}
                        >
                          {item.value}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopy(itemCopyId, item.value)}
                          title={
                            copied
                              ? copied.ok
                                ? '已复制'
                                : '复制失败，请手动选择文本'
                              : `复制「${item.label}」的值`
                          }
                          aria-label={
                            copied?.ok
                              ? `已复制「${item.label}」的值`
                              : `复制「${item.label}」的值`
                          }
                          className="mt-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                        >
                          {copied ? (
                            copied.ok ? (
                              <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                            ) : (
                              <X className="h-3 w-3 text-red-500" aria-hidden="true" />
                            )
                          ) : (
                            <Copy className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    )}
                    {item.note && (
                      <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                        {item.note}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {isConfirming ? (
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        <span className="text-[10px] text-zinc-500 dark:text-zinc-400">确认删除？</span>
                        <button
                          type="button"
                          onClick={() => void handleDeleteManual(item)}
                          disabled={busy !== null}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-red-600 px-2 py-1 text-[10px] font-medium text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {deleteBusy && (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          )}
                          删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          disabled={deleteBusy}
                          className="cursor-pointer rounded-md border border-zinc-200 bg-white px-2 py-1 text-[10px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => startEditManual(item)}
                          disabled={busy !== null}
                          title="编辑"
                          aria-label={`编辑「${item.label}」`}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setManualError(null);
                            setConfirmDeleteId(item.id);
                          }}
                          disabled={busy !== null}
                          title="删除"
                          aria-label={`删除「${item.label}」`}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {/* Add / edit form */}
        <form
          ref={formRef}
          onSubmit={(event) => void handleSubmitManual(event)}
          noValidate
          className="mt-3.5 scroll-mt-4 rounded-xl border border-indigo-200/70 bg-white/80 p-3.5 dark:border-indigo-500/20 dark:bg-zinc-900/50"
        >
          <h4 className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
            {editingId ? '编辑补充配置' : '添加补充配置'}
          </h4>
          <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 flex items-center gap-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                配置名称 <span className="text-red-500" aria-hidden="true">*</span>
              </span>
              <input
                ref={labelInputRef}
                type="text"
                value={manualForm.label}
                onChange={(event) => {
                  setManualForm((prev) => ({ ...prev, label: event.target.value }));
                  if (formError) setFormError(null);
                }}
                maxLength={120}
                placeholder="例如：首次启动前初始化数据库"
                aria-required="true"
                aria-invalid={!!formError && manualForm.label.trim() === ''}
                className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                值 / 命令 / 路径 <span className="font-normal text-zinc-400">（可选）</span>
              </span>
              <input
                type="text"
                value={manualForm.value}
                onChange={(event) => {
                  setManualForm((prev) => ({ ...prev, value: event.target.value }));
                  if (formError) setFormError(null);
                }}
                maxLength={2000}
                placeholder="例如：npm run db:init 或 ./data/app.db"
                className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-[11px] text-zinc-800 placeholder:font-sans placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
              />
            </label>
          </div>
          <label className="mt-2.5 block">
            <span className="mb-1 block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
              备注 <span className="font-normal text-zinc-400">（可选）</span>
            </span>
            <textarea
              rows={2}
              value={manualForm.note}
              onChange={(event) => {
                setManualForm((prev) => ({ ...prev, note: event.target.value }));
                if (formError) setFormError(null);
              }}
              maxLength={1000}
              placeholder="说明这条配置什么时候需要、要注意什么…"
              className="w-full resize-y rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-zinc-800 placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
          </label>
          {formError && (
            <p
              role="alert"
              className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
            >
              <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              {formError}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] text-zinc-400 dark:text-zinc-500">
              {editingId ? '保存后立即生效' : `已添加 ${manualTotal}/${MANUAL_ITEM_LIMIT} 条`}
            </span>
            <div className="flex items-center gap-1.5">
              {(editingId || hasManualDraft) && (
                <button
                  type="button"
                  onClick={resetManualForm}
                  disabled={busy === 'form'}
                  className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {editingId ? '取消编辑' : '清空'}
                </button>
              )}
              <button
                type="submit"
                disabled={busy === 'form' || (!editingId && manualTotal >= MANUAL_ITEM_LIMIT)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'form' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : editingId ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {busy === 'form' ? '保存中…' : editingId ? '保存修改' : '添加配置'}
              </button>
            </div>
          </div>
          {!editingId && manualTotal >= MANUAL_ITEM_LIMIT && (
            <p className="mt-1.5 text-[10px] text-amber-600 dark:text-amber-400">
              已达 {MANUAL_ITEM_LIMIT} 条上限，可编辑或删除已有条目。
            </p>
          )}
        </form>

        {/* Notes */}
        <div className="mt-4 rounded-xl border border-indigo-200/70 bg-white/80 p-3.5 dark:border-indigo-500/20 dark:bg-zinc-900/50">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={noteId}
              className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100"
            >
              <NotebookPen className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" aria-hidden="true" />
              配置备注
            </label>
            <div className="flex items-center gap-2">
              {noteDirty && (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                  有未保存修改
                </span>
              )}
              {noteSaved && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                  已保存
                </span>
              )}
            </div>
          </div>
          <textarea
            ref={noteTextareaRef}
            id={noteId}
            rows={4}
            value={noteDraft}
            onChange={(event) => handleNoteChange(event.target.value)}
            maxLength={4000}
            placeholder="例如：启动前先执行数据库迁移；密钥在 .env.local（只写位置，别写明文密钥）；常见报错与解决方法…"
            className="mt-2 max-h-[320px] min-h-[96px] w-full resize-none overflow-y-auto rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-xs leading-relaxed text-zinc-800 placeholder:text-zinc-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
          {noteError && (
            <p
              role="alert"
              className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-red-600 dark:text-red-400"
            >
              <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
              {noteError}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <p className="flex items-start gap-1.5 text-[10px] leading-relaxed text-zinc-400 dark:text-zinc-500">
                <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                只保存在本机；请勿写明文密钥 / Token，写清存放位置即可。
              </p>
              <p className="text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                {noteDraft.length}/4000
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {noteDirty && (
                <button
                  type="button"
                  onClick={resetNoteDraft}
                  disabled={busy === 'note'}
                  className="cursor-pointer rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  还原
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleSaveNote()}
                disabled={!noteDirty || busy !== null}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy === 'note' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {busy === 'note' ? '保存中…' : '保存备注'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <span className="sr-only" role="status" aria-live="polite">
        {copyFeedback?.ok
          ? '已复制到剪贴板'
          : copyFeedback && !copyFeedback.ok
            ? '复制失败，请手动选择文本'
            : ''}
      </span>
    </div>
  );
}
