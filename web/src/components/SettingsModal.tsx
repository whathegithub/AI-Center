import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Map as MapIcon, Plug, Save, X } from 'lucide-react';
import {
  api,
  copyTextToClipboard,
  type AppSettings,
  type McpInfo,
  type SystemStatus,
} from '../api';

interface Props {
  onClose: () => void;
}

export function SettingsModal({ onClose }: Props) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [mcpInfo, setMcpInfo] = useState<McpInfo | null>(null);
  const [copiedMcp, setCopiedMcp] = useState<'json' | 'rule' | 'mapRule' | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.getSettings().then((r) => setSettings(r.settings));
    void api.getStatus().then(setStatus);
    void api.getMcpInfo().then(setMcpInfo).catch(() => {});
  }, []);

  const copyMcp = async (kind: 'json' | 'rule' | 'mapRule', text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedMcp(kind);
      setTimeout(() => setCopiedMcp(null), 1600);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    try {
      const res = await api.saveSettings({
        pollIntervalSec: settings.pollIntervalSec,
        stalledDays: settings.stalledDays,
        sessionGapMinutes: settings.sessionGapMinutes,
        retentionDays: settings.retentionDays,
        llmSummaryEnabled: settings.llmSummaryEnabled,
        llmApiUrl: settings.llmApiUrl,
        llmModel: settings.llmModel,
        ...(clearKey
          ? { clearLlmApiKey: true }
          : apiKeyDraft.trim()
            ? { llmApiKey: apiKeyDraft.trim() }
            : {}),
      });
      setSettings(res.settings);
      setApiKeyDraft('');
      setClearKey(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const degradedWarnings = status ? Object.entries(status.scheduler.degradedWatchers ?? {}) : [];
  const permWarnings = status ? Object.entries(status.scheduler.permissionWarnings ?? {}) : [];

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
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">设置与健康状态</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {status && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                  <div className="text-zinc-400">数据库</div>
                  <div className="font-mono text-zinc-800 dark:text-zinc-200 mt-0.5">{status.driver}</div>
                </div>
                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                  <div className="text-zinc-400">项目 / 失联</div>
                  <div className="font-semibold text-zinc-800 dark:text-zinc-200 mt-0.5">
                    {status.projects.total}
                    {status.projects.missing > 0 && (
                      <span className="text-red-500 ml-1">({status.projects.missing})</span>
                    )}
                  </div>
                </div>
                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3">
                  <div className="text-zinc-400">实时连接</div>
                  <div className="font-semibold text-emerald-600 mt-0.5">{status.sseClients} 在线</div>
                </div>
              </div>

              {(degradedWarnings.length > 0 || permWarnings.length > 0) && (
                <div className="rounded-xl border border-amber-300/60 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-500/[0.08] p-3 space-y-1.5 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    监控健康提醒
                  </div>
                  {permWarnings.map(([pid, msg]) => (
                    <div key={`perm-${pid}`} className="text-[11px] text-zinc-600 dark:text-zinc-300">
                      • {msg}
                    </div>
                  ))}
                  {degradedWarnings.map(([pid, msg]) => (
                    <div key={`deg-${pid}`} className="text-[11px] text-zinc-600 dark:text-zinc-300">
                      • {pid.slice(0, 8)}：{msg}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {settings && (
            <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">巡检间隔（秒）</span>
                  <input
                    type="number"
                    min={15}
                    max={3600}
                    value={settings.pollIntervalSec}
                    onChange={(e) =>
                      setSettings({ ...settings, pollIntervalSec: Number(e.target.value) })
                    }
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">停滞判定（天）</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={settings.stalledDays}
                    onChange={(e) =>
                      setSettings({ ...settings, stalledDays: Number(e.target.value) })
                    }
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">工作片段切分（分钟）</span>
                  <input
                    type="number"
                    min={10}
                    max={1440}
                    value={settings.sessionGapMinutes}
                    onChange={(e) =>
                      setSettings({ ...settings, sessionGapMinutes: Number(e.target.value) })
                    }
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs text-zinc-500">噪点事件保留（天，0 不清理）</span>
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    value={settings.retentionDays}
                    onChange={(e) =>
                      setSettings({ ...settings, retentionDays: Number(e.target.value) })
                    }
                    className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 text-sm"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      AI Runbook 提炼（可选）
                    </div>
                    <p className="text-[11px] leading-relaxed text-zinc-400 mt-0.5">
                      接入任意 OpenAI 兼容接口（自动补全 `/v1/chat/completions`）；未启用或失败时自动回退本地启发式。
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
                    <span className="flex items-center justify-between text-xs text-zinc-500">
                      <span>API Key</span>
                      {settings.hasLlmApiKey && !clearKey && (
                        <button
                          type="button"
                          onClick={() => setClearKey(true)}
                          className="text-[10.5px] text-red-500 hover:underline cursor-pointer"
                        >
                          清除已存密钥
                        </button>
                      )}
                    </span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={apiKeyDraft}
                      onChange={(e) => {
                        setApiKeyDraft(e.target.value);
                        if (clearKey) setClearKey(false);
                      }}
                      placeholder={
                        clearKey
                          ? '保存后将清除'
                          : settings.hasLlmApiKey
                            ? '已配置（留空保持不变）'
                            : 'sk-…'
                      }
                      className="w-full rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-1.5 font-mono text-xs"
                    />
                  </label>
                </div>
                <p className="text-[11px] text-zinc-400">
                  API Key 仅保存在本机 SQLite，服务端接口不再回显明文。
                </p>
              </div>

              {error && <div className="text-xs text-red-600">{error}</div>}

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

          {mcpInfo && (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-500/[0.06] p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                      <MapIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Project Map 全局规则（无需 MCP 也能自动追踪）
                    </div>
                    <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400 mt-0.5">
                      贴到全局 User Rules / CLAUDE.md / AGENTS.md：每个项目各自维护根目录的 <code>PROJECT_MAP.md</code>（或 <code>.ai/PROJECT_MAP.md</code>），AI-Center 自动监听解析并生成进展时间线。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyMcp('mapRule', mcpInfo.projectMapRuleSnippet)}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                  >
                    {copiedMcp === 'mapRule' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedMcp === 'mapRule' ? '已复制' : '复制地图规则'}
                  </button>
                </div>
                <pre className="rounded-lg bg-zinc-950 text-zinc-100 p-2.5 font-mono text-[10.5px] overflow-x-auto leading-relaxed whitespace-pre-wrap">
                  {mcpInfo.projectMapRuleSnippet}
                </pre>
              </div>

              <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-500/30 bg-indigo-50/40 dark:bg-indigo-500/[0.06] p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                      <Plug className="w-3.5 h-3.5 text-indigo-500" />
                      MCP 主动接入（全局配置一次，可选增强）
                    </div>
                    <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400 mt-0.5">
                      粘贴到 Cursor / Claude Code 全局 MCP 配置，即可让 AI 主动拉取上下文、更新项目地图并回写进展、坑点与待办。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyMcp('json', mcpInfo.configJson)}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                  >
                    {copiedMcp === 'json' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedMcp === 'json' ? '已复制' : '复制 JSON'}
                  </button>
                </div>
                <pre className="rounded-lg bg-zinc-950 text-zinc-100 p-2.5 font-mono text-[10.5px] overflow-x-auto leading-relaxed">
                  {mcpInfo.configJson}
                </pre>
                <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>含 Project Map + MCP 的合并版全局规则：</span>
                  <button
                    type="button"
                    onClick={() => void copyMcp('rule', mcpInfo.globalRuleSnippet)}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-[10.5px] text-zinc-700 dark:text-zinc-200 cursor-pointer"
                  >
                    {copiedMcp === 'rule' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    {copiedMcp === 'rule' ? '已复制' : '复制合并规则'}
                  </button>
                </div>
                <p className="text-[10.5px] text-zinc-400 leading-relaxed">
                  工具清单：<code>get_project_context</code>、<code>update_project_map</code>、<code>report_progress</code>、<code>report_note</code>、<code>report_checklist_item</code>、<code>report_runtime</code>（未收录项目自动忽略，已拦截疑似密钥明文）。
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
