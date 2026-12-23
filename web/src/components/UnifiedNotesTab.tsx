import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ListTodo,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  Save,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  copyTextToClipboard,
  formatRelativeTime,
  type ConfigBoardManualItem,
  type ConfigBoardManualItemInput,
  type ConfigBoardPayload,
  type Note,
} from '../api';

type EntryKind = 'todo' | Note['kind'];

const NOTE_KIND_LABEL: Record<Note['kind'], string> = {
  progress: '进展',
  decision: '坑点 / 决策',
  milestone: '里程碑',
  abandon: '搁置原因',
};

interface Props {
  projectId: string;
  notes: Note[];
  board: ConfigBoardPayload | null;
  onRefreshAll: () => Promise<void>;
  onBoardUpdated: (next: ConfigBoardPayload) => void;
  onError: (msg: string) => void;
}

function makeManualId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `todo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toInput(item: ConfigBoardManualItem): ConfigBoardManualItemInput {
  return {
    id: item.id,
    label: item.label,
    value: item.value,
    note: item.note ?? null,
    done: item.done,
  };
}

export function UnifiedNotesTab({
  projectId,
  notes,
  board,
  onRefreshAll,
  onBoardUpdated,
  onError,
}: Props) {
  // Unified quick composer
  const [kind, setKind] = useState<EntryKind>('progress');
  const [content, setContent] = useState('');
  const [todoValue, setTodoValue] = useState('');
  const [pinProgress, setPinProgress] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Manual checklist edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editValue, setEditValue] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Dirty-protected memo (backed by config_board.note)
  const savedMemo = board?.manual.note ?? '';
  const [memoDraft, setMemoDraft] = useState(savedMemo);
  const memoDirtyRef = useRef(false);
  const [memoDirty, setMemoDirty] = useState(false);
  const [savingMemo, setSavingMemo] = useState(false);
  const [memoSaved, setMemoSaved] = useState(false);

  useEffect(() => {
    memoDirtyRef.current = false;
    setMemoDirty(false);
    setMemoDraft(savedMemo);
    setEditingId(null);
    setConfirmDeleteId(null);
  }, [projectId]);

  useEffect(() => {
    if (!memoDirtyRef.current) {
      setMemoDraft(savedMemo);
    }
  }, [savedMemo]);

  const manualItems = board?.manual.items ?? [];
  const pendingCount = manualItems.filter((i) => !i.done).length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = content.trim();
    if (!text) return;
    setSubmitting(true);
    try {
      if (kind === 'todo') {
        const nextItems = [
          ...manualItems.map(toInput),
          {
            id: makeManualId(),
            label: text.slice(0, 120),
            value: todoValue.trim(),
            note: null,
            done: false,
          },
        ];
        const nextBoard = await api.saveConfigBoard(projectId, { items: nextItems });
        onBoardUpdated(nextBoard);
        setContent('');
        setTodoValue('');
      } else {
        await api.addNote(projectId, {
          kind,
          content: text,
          pinned: kind === 'progress' && pinProgress,
        });
        setContent('');
        await onRefreshAll();
      }
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleTodo = async (item: ConfigBoardManualItem) => {
    try {
      const items = manualItems.map((it) => ({
        ...toInput(it),
        done: it.id === item.id ? !it.done : it.done,
      }));
      const nextBoard = await api.saveConfigBoard(projectId, { items });
      onBoardUpdated(nextBoard);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleSaveEditTodo = async (id: string) => {
    if (!editLabel.trim()) return;
    try {
      const items = manualItems.map((it) =>
        it.id === id
          ? { ...toInput(it), label: editLabel.trim(), value: editValue.trim() }
          : toInput(it),
      );
      const nextBoard = await api.saveConfigBoard(projectId, { items });
      onBoardUpdated(nextBoard);
      setEditingId(null);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleDeleteTodo = async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      setTimeout(() => setConfirmDeleteId((p) => (p === id ? null : p)), 3500);
      return;
    }
    try {
      const items = manualItems.filter((it) => it.id !== id).map(toInput);
      const nextBoard = await api.saveConfigBoard(projectId, { items });
      onBoardUpdated(nextBoard);
      setConfirmDeleteId(null);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleSaveMemo = async () => {
    setSavingMemo(true);
    try {
      const nextBoard = await api.saveConfigBoard(projectId, { note: memoDraft });
      onBoardUpdated(nextBoard);
      memoDirtyRef.current = false;
      setMemoDirty(false);
      setMemoSaved(true);
      setTimeout(() => setMemoSaved(false), 2000);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSavingMemo(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Unified Quick Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'progress', label: '进展' },
                { id: 'todo', label: '前置待办' },
                { id: 'decision', label: '坑点 / 决策' },
                { id: 'milestone', label: '里程碑' },
                { id: 'abandon', label: '搁置原因' },
              ] as Array<{ id: EntryKind; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setKind(opt.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  kind === opt.id
                    ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900'
                    : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {kind === 'progress' && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 cursor-pointer">
              <input
                type="checkbox"
                checked={pinProgress}
                onChange={(e) => setPinProgress(e.target.checked)}
              />
              置顶到概览与卡片
            </label>
          )}
        </div>

        {kind === 'todo' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={120}
              placeholder="例如：首次运行前先初始化数据库"
              className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs focus:outline-none focus:border-zinc-400"
            />
            <input
              value={todoValue}
              onChange={(e) => setTodoValue(e.target.value)}
              maxLength={2000}
              placeholder="命令 / 路径 / 位置（可选，请勿填密钥明文）"
              className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 font-mono text-xs focus:outline-none focus:border-zinc-400"
            />
          </div>
        ) : (
          <textarea
            rows={3}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                void handleSubmit(e);
              }
            }}
            placeholder={
              kind === 'progress'
                ? '记下刚做完什么、下次回来从哪继续…（⌘Enter 保存）'
                : kind === 'decision'
                  ? '记下踩坑点、技术取舍或容易忘的约定…'
                  : '记下关键信息…'
            }
            className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-sm focus:outline-none focus:border-zinc-400"
          />
        )}

        <div className="flex items-center justify-between gap-2">
          <span className="text-[10.5px] text-zinc-400">
            统一收纳：待办、进展与坑点都会自动进入「AI 上下文」
          </span>
          <button
            type="submit"
            disabled={submitting || !content.trim()}
            className="inline-flex items-center gap-1 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3.5 py-1.5 text-xs font-medium disabled:opacity-40 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {kind === 'todo' ? '添加待办' : '保存记录'}
          </button>
        </div>
      </form>

      {/* Checklist Section (reuses config_board.items) */}
      <section className="rounded-2xl border border-indigo-200/70 dark:border-indigo-500/25 bg-indigo-50/35 dark:bg-indigo-500/[0.05] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
            <ListTodo className="w-3.5 h-3.5 text-indigo-500" />
            前置与待办清单
            <span className="text-[11px] font-normal text-zinc-400">
              （{manualItems.length - pendingCount}/{manualItems.length} 已完成）
            </span>
          </div>
        </div>

        {manualItems.length === 0 ? (
          <p className="text-xs text-zinc-400 py-1">
            暂无待办项。上方选择「前置待办」即可添加，比如“先启动 Docker”“密钥存放在 ~/.config/xxx”。
          </p>
        ) : (
          <ul className="divide-y divide-indigo-100 dark:divide-indigo-500/15 rounded-xl border border-indigo-200/60 dark:border-indigo-500/20 bg-white/80 dark:bg-zinc-900/60 overflow-hidden">
            {manualItems.map((item) => {
              const isEditing = editingId === item.id;
              return (
                <li key={item.id} className="px-3 py-2.5 flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => void handleToggleTodo(item)}
                    className="mt-0.5 h-4 w-4 accent-indigo-600 cursor-pointer shrink-0"
                  />
                  {isEditing ? (
                    <div className="flex-1 space-y-2">
                      <input
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1 text-xs"
                      />
                      <input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        placeholder="命令/路径（可选）"
                        className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1 font-mono text-xs"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded border border-zinc-200 dark:border-zinc-700 px-2 py-0.5 text-[11px] text-zinc-500 cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSaveEditTodo(item.id)}
                          className="rounded bg-indigo-600 text-white px-2 py-0.5 text-[11px] cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div
                          className={`text-xs font-medium ${
                            item.done
                              ? 'line-through text-zinc-400'
                              : 'text-zinc-800 dark:text-zinc-100'
                          }`}
                        >
                          {item.label}
                        </div>
                        {item.value && (
                          <div className="flex items-center gap-1.5">
                            <code className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300 break-all">
                              {item.value}
                            </code>
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await copyTextToClipboard(item.value);
                                if (ok) {
                                  setCopiedId(item.id);
                                  setTimeout(() => setCopiedId(null), 1500);
                                }
                              }}
                              className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                            >
                              {copiedId === item.id ? (
                                <Check className="w-3 h-3 text-emerald-500" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        )}
                        {item.note && (
                          <p className="text-[11px] text-zinc-500 whitespace-pre-wrap">{item.note}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(item.id);
                            setEditLabel(item.label);
                            setEditValue(item.value);
                          }}
                          className="p-1 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTodo(item.id)}
                          className={`rounded text-[10px] transition cursor-pointer ${
                            confirmDeleteId === item.id
                              ? 'px-1.5 py-0.5 bg-red-600 text-white'
                              : 'p-1 text-zinc-400 hover:text-red-500'
                          }`}
                        >
                          {confirmDeleteId === item.id ? '确认' : <Trash2 className="w-3 h-3" />}
                        </button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Memo Section (reuses config_board.note, dirty-protected) */}
      <section className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
            <NotebookPen className="w-3.5 h-3.5 text-zinc-500" />
            长期备忘录（环境约定 / 踩坑汇总）
          </span>
          <div className="flex items-center gap-2 text-[11px]">
            {memoDirty && <span className="text-amber-600 dark:text-amber-400">未保存</span>}
            {memoSaved && <span className="text-emerald-600 dark:text-emerald-400">已保存</span>}
          </div>
        </div>
        <textarea
          rows={4}
          value={memoDraft}
          onChange={(e) => {
            setMemoDraft(e.target.value);
            const dirty = e.target.value !== savedMemo;
            memoDirtyRef.current = dirty;
            setMemoDirty(dirty);
          }}
          maxLength={4000}
          placeholder="记录长期有效的配置约定、常用账号位置、已知坑点…"
          className="w-full rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs leading-relaxed focus:outline-none focus:border-zinc-400"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-400">
            <ShieldAlert className="w-3 h-3 shrink-0" />
            仅存本机，请勿写入明文密钥 / Token
          </span>
          <div className="flex items-center gap-1.5">
            {memoDirty && (
              <button
                type="button"
                onClick={() => {
                  setMemoDraft(savedMemo);
                  memoDirtyRef.current = false;
                  setMemoDirty(false);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 px-2.5 py-1 text-[11px] text-zinc-500 cursor-pointer"
              >
                <X className="w-3 h-3" />
                还原
              </button>
            )}
            <button
              type="button"
              disabled={!memoDirty || savingMemo}
              onClick={() => void handleSaveMemo()}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer"
            >
              <Save className="w-3 h-3" />
              {savingMemo ? '保存中…' : '保存备忘'}
            </button>
          </div>
        </div>
      </section>

      {/* Chronological Notes Timeline */}
      <section className="space-y-2.5">
        <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 px-0.5">
          历史手记（{notes.length}）
        </div>
        {notes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 py-6 text-center text-xs text-zinc-400">
            还没有手记记录
          </div>
        ) : (
          notes.map((n) => (
            <div
              key={n.id}
              className={`rounded-xl border p-3.5 space-y-1.5 ${
                n.pinned && n.kind === 'progress'
                  ? 'border-blue-200/80 dark:border-blue-500/30 bg-blue-50/40 dark:bg-blue-500/[0.06]'
                  : 'border-zinc-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900/50'
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 text-[10.5px] font-medium text-zinc-600 dark:text-zinc-300">
                    {NOTE_KIND_LABEL[n.kind]}
                  </span>
                  {n.pinned && n.kind === 'progress' && (
                    <span className="text-[10.5px] text-blue-600 dark:text-blue-300 font-medium">
                      已置顶
                    </span>
                  )}
                  <span className="text-[11px] text-zinc-400">
                    {formatRelativeTime(n.createdAt)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {n.kind === 'progress' && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.patchNote(n.id, { pinned: !n.pinned });
                          await onRefreshAll();
                        } catch (err) {
                          onError((err as Error).message);
                        }
                      }}
                      title={n.pinned ? '取消置顶' : '置顶为当前进展'}
                      className={`p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer ${
                        n.pinned ? 'text-blue-600' : 'text-zinc-400'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.deleteNote(n.id);
                        await onRefreshAll();
                      } catch (err) {
                        onError((err as Error).message);
                      }
                    }}
                    className="p-1 rounded hover:bg-red-500/10 text-zinc-400 hover:text-red-500 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-sm text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed">
                {n.content}
              </p>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
