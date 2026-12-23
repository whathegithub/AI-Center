import React, { useEffect, useState } from 'react';
import { ArrowUp, Check, Folder, FolderOpen, FolderSearch, Plus, X } from 'lucide-react';
import { api } from '../api';

interface Props {
  platform?: string;
  onClose: () => void;
  onImported: () => void;
}

export function AddProjectModal({ platform = 'darwin', onClose, onImported }: Props) {
  const isMac = platform === 'darwin';
  const [tab, setTab] = useState<'paste' | 'browse' | 'scan'>('paste');
  const [pasteText, setPasteText] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickingNative, setPickingNative] = useState(false);

  // Directory browser
  const [fsData, setFsData] = useState<{
    currentPath: string;
    parentPath: string | null;
    isProject: boolean;
    imported: boolean;
    entries: Array<{ name: string; path: string; isProject: boolean; isGit: boolean; imported: boolean }>;
  } | null>(null);

  // Scanner
  const [scanPath, setScanPath] = useState('~/Downloads');
  const [scanDepth, setScanDepth] = useState(1);
  const [candidates, setCandidates] = useState<
    Array<{ path: string; name: string; isGit: boolean; manifests: string[]; imported: boolean }>
  >([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});

  const loadFs = async (p?: string) => {
    try {
      const res = await api.listFs(p);
      setFsData(res);
    } catch (err) {
      setMessage((err as Error).message);
    }
  };

  useEffect(() => {
    if (tab === 'browse' && !fsData) {
      void loadFs();
    }
  }, [tab]);

  const doImport = async (paths: string[]) => {
    if (paths.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.importProjects(paths);
      if (res.created.length > 0) {
        onImported();
        setMessage(
          `已添加 ${res.created.length} 个项目${
            res.skipped.length ? `（跳过 ${res.skipped.length} 个）` : ''
          }`,
        );
        setPasteText('');
        setSelected({});
        if (fsData) void loadFs(fsData.currentPath);
        setCandidates((prev) =>
          prev.map((c) => (paths.includes(c.path) ? { ...c, imported: true } : c)),
        );
      } else if (res.skipped.length > 0) {
        setMessage(`未添加：${res.skipped[0].reason}`);
      }
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePickNative = async () => {
    setPickingNative(true);
    setMessage(null);
    try {
      const res = await api.pickNativeFolders();
      if (res.cancelled || res.paths.length === 0) return;
      await doImport(res.paths);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setPickingNative(false);
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const paths = pasteText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    void doImport(paths);
  };

  const handleScan = async (mode: 'container' | 'home') => {
    setBusy(true);
    setMessage(null);
    setCandidates([]);
    setSelected({});
    try {
      const res = await api.scanDiscovery({
        mode,
        path: mode === 'container' ? scanPath : undefined,
        depth: mode === 'home' ? 4 : scanDepth,
        saveRoot: mode === 'container',
      });
      setCandidates(res.candidates);
      setMessage(`在 ${res.rootPath} 下找到 ${res.candidates.length} 个项目`);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectedPaths = Object.entries(selected)
    .filter(([, v]) => v)
    .map(([k]) => k);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100 dark:border-zinc-800">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">添加项目</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4 pb-3 border-b border-zinc-100 dark:border-zinc-800 space-y-3">
          {isMac && (
            <button
              type="button"
              onClick={handlePickNative}
              disabled={pickingNative || busy}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-700 dark:hover:bg-white text-white dark:text-zinc-900 px-4 py-2.5 text-sm font-medium shadow-xs transition disabled:opacity-50 cursor-pointer"
            >
              <FolderOpen className="w-4 h-4" />
              {pickingNative ? '请在弹出的系统窗口中选择目录…' : '打开系统窗口选择项目文件夹（支持多选）'}
            </button>
          )}

          <div className="flex items-center gap-1.5">
            {[
              { id: 'paste', label: '粘贴路径' },
              { id: 'browse', label: '网页浏览' },
              { id: 'scan', label: '批量扫描' },
            ].map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setTab(t.id as typeof tab);
                  setMessage(null);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  tab === t.id
                    ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/60'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-5 space-y-4">
          {message && (
            <div className="rounded-xl bg-zinc-100 dark:bg-zinc-800 px-3.5 py-2 text-xs text-zinc-700 dark:text-zinc-300">
              {message}
            </div>
          )}

          {tab === 'paste' && (
            <form onSubmit={handlePasteSubmit} className="space-y-3">
              <p className="text-xs text-zinc-500">
                粘贴一个或多个项目目录路径（每行一个，支持 <code className="font-mono">~/...</code>）：
              </p>
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={`/path/to/your-project\n~/projects/another-tool`}
                className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3.5 py-2.5 font-mono text-xs text-zinc-800 dark:text-zinc-200 focus:outline-none focus:border-zinc-400"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy || !pasteText.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 py-2 text-xs font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加到展架
                </button>
              </div>
            </form>
          )}

          {tab === 'browse' && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              {!fsData ? (
                <div className="p-6 text-center text-xs text-zinc-400">加载目录中…</div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 border-b border-zinc-100 dark:border-zinc-800">
                    <div className="flex items-center gap-2 min-w-0">
                      {fsData.parentPath && (
                        <button
                          onClick={() => loadFs(fsData.parentPath!)}
                          className="p-1 rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <span className="font-mono text-xs text-zinc-600 dark:text-zinc-400 truncate">
                        {fsData.currentPath}
                      </span>
                    </div>
                    <button
                      disabled={fsData.imported || busy}
                      onClick={() => doImport([fsData.currentPath])}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-2.5 py-1 text-xs font-medium disabled:opacity-40 shrink-0 cursor-pointer"
                    >
                      {fsData.imported ? '已添加' : '添加当前目录'}
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
                    {fsData.entries.map((entry) => (
                      <div
                        key={entry.path}
                        className="flex items-center justify-between px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                      >
                        <button
                          onClick={() => loadFs(entry.path)}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <Folder className="w-4 h-4 text-zinc-400 shrink-0" />
                          <span className="text-sm text-zinc-800 dark:text-zinc-200 truncate">
                            {entry.name}
                          </span>
                          {entry.isProject && (
                            <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                              项目
                            </span>
                          )}
                        </button>
                        {entry.imported ? (
                          <span className="inline-flex items-center gap-1 text-xs text-zinc-400">
                            <Check className="w-3 h-3" /> 已添加
                          </span>
                        ) : (
                          <button
                            onClick={() => doImport([entry.path])}
                            className="rounded-md border border-zinc-200 dark:border-zinc-700 px-2 py-0.5 text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            添加
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'scan' && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <input
                  value={scanPath}
                  onChange={(e) => setScanPath(e.target.value)}
                  placeholder="输入父目录路径，如 ~/Downloads/ai"
                  className="flex-1 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                />
                <select
                  value={scanDepth}
                  onChange={(e) => setScanDepth(Number(e.target.value))}
                  className="rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 py-1.5 text-xs"
                >
                  <option value={1}>1 层</option>
                  <option value={2}>2 层</option>
                </select>
                <button
                  onClick={() => handleScan('container')}
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  <FolderSearch className="w-3.5 h-3.5" />
                  扫描
                </button>
              </div>
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>或者全盘找回散落项目：</span>
                <button
                  onClick={() => handleScan('home')}
                  disabled={busy}
                  className="underline hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
                >
                  扫描整个家目录（限深 4 层）
                </button>
              </div>

              {candidates.length > 0 && (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-2 bg-zinc-50 dark:bg-zinc-950 border-b border-zinc-100 dark:border-zinc-800 text-xs">
                    <span className="text-zinc-500">已选 {selectedPaths.length} 个</span>
                    <button
                      disabled={selectedPaths.length === 0 || busy}
                      onClick={() => doImport(selectedPaths)}
                      className="rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-2.5 py-1 text-xs font-medium disabled:opacity-40 cursor-pointer"
                    >
                      批量添加
                    </button>
                  </div>
                  <div className="max-h-60 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800">
                    {candidates.map((c) => (
                      <label
                        key={c.path}
                        className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            disabled={c.imported}
                            checked={Boolean(selected[c.path])}
                            onChange={(e) =>
                              setSelected((prev) => ({ ...prev, [c.path]: e.target.checked }))
                            }
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-800 dark:text-zinc-200">
                              {c.name}
                            </div>
                            <div className="font-mono text-[11px] text-zinc-400 truncate">
                              {c.path}
                            </div>
                          </div>
                        </div>
                        {c.imported && <span className="text-[11px] text-zinc-400 shrink-0">已添加</span>}
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
