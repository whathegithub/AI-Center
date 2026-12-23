import React, { useEffect, useState } from 'react';
import { Save, X } from 'lucide-react';
import { api, type AppSettings, type SystemStatus } from '../api';

interface Props {
  onClose: () => void;
}

export function SettingsModal({ onClose }: Props) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void api.getSettings().then((r) => setSettings(r.settings));
    void api.getStatus().then(setStatus);
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    await api.saveSettings(settings);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100 dark:border-zinc-800">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">设置与状态</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {status && (
            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                <div className="text-zinc-400">数据库</div>
                <div className="font-mono text-zinc-800 dark:text-zinc-200 mt-0.5">{status.driver}</div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                <div className="text-zinc-400">项目总数</div>
                <div className="font-semibold text-zinc-800 dark:text-zinc-200 mt-0.5">{status.projects.total}</div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                <div className="text-zinc-400">实时连接</div>
                <div className="font-semibold text-emerald-600 mt-0.5">{status.sseClients} 在线</div>
              </div>
            </div>
          )}

          {settings && (
            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">巡检间隔（秒）</span>
                  <input
                    type="number"
                    min={15}
                    max={3600}
                    value={settings.pollIntervalSec}
                    onChange={(e) => setSettings({ ...settings, pollIntervalSec: Number(e.target.value) })}
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">停滞天数</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={settings.stalledDays}
                    onChange={(e) => setSettings({ ...settings, stalledDays: Number(e.target.value) })}
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      AI 项目解读（可选）
                    </div>
                    <p className="text-[11px] leading-relaxed text-zinc-400 mt-0.5">
                      接入任意 OpenAI 兼容接口；未启用或调用失败时自动回退本地启发式分析。
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 shrink-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.llmSummaryEnabled}
                      onChange={(e) =>
                        setSettings({ ...settings, llmSummaryEnabled: e.target.checked })
                      }
                    />
                    启用
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">API 地址</span>
                  <input
                    value={settings.llmApiUrl}
                    onChange={(e) => setSettings({ ...settings, llmApiUrl: e.target.value })}
                    placeholder="https://api.openai.com/v1"
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                  />
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs text-zinc-500">模型</span>
                    <input
                      value={settings.llmModel}
                      onChange={(e) => setSettings({ ...settings, llmModel: e.target.value })}
                      placeholder="gpt-4o-mini"
                      className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs text-zinc-500">API Key</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={settings.llmApiKey}
                      onChange={(e) => setSettings({ ...settings, llmApiKey: e.target.value })}
                      placeholder="sk-…"
                      className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                    />
                  </label>
                </div>
                <p className="text-[11px] text-zinc-400">
                  API Key 仅保存在本机 SQLite，只会在调用你填写的 API 地址时发送。
                </p>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-xs text-emerald-600">{saved ? '已保存' : ''}</span>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-4 py-2 text-xs font-medium cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  保存设置
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
