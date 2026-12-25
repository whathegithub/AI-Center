import path from 'node:path';
import readline from 'node:readline';

const DEFAULT_SERVER_URL = 'http://127.0.0.1:8787';

function getServerUrl(): string {
  const raw = (process.env.AI_CENTER_URL || DEFAULT_SERVER_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return raw;
    }
  } catch {
    // fallback below
  }
  return DEFAULT_SERVER_URL;
}

export const MCP_TOOLS = [
  {
    name: 'get_project_context',
    description:
      '读取项目在 AI-Center 中保存的上下文：定位、置顶进展、告警项（缺 env/路径失效/停滞）、30 秒 Runbook、前置待办与最近动态。未收录项目会返回提示。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: {
          type: 'string',
          description: '项目根目录绝对路径（如当前工作目录）',
        },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'report_progress',
    description:
      '主动向 AI-Center 上报项目当前进展与交接断点（默认置顶到项目卡片与概览页）。严禁包含明文密钥或 Token。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: '项目根目录绝对路径' },
        content: {
          type: 'string',
          description: '简洁说明刚完成了什么、卡在哪、下次从哪里继续',
        },
        pin: {
          type: 'boolean',
          description: '是否置顶为当前进展（默认 true）',
        },
      },
      required: ['projectPath', 'content'],
    },
  },
  {
    name: 'report_note',
    description:
      '主动记录项目的关键决策、踩坑点、阶段里程碑或搁置原因到 AI-Center。严禁包含明文密钥或 Token。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: '项目根目录绝对路径' },
        kind: {
          type: 'string',
          enum: ['decision', 'milestone', 'abandon', 'progress'],
          description: '记录类型：decision(决策/坑点)、milestone(里程碑)、abandon(搁置原因)、progress(进展)',
        },
        content: { type: 'string', description: '记录正文' },
      },
      required: ['projectPath', 'kind', 'content'],
    },
  },
  {
    name: 'report_checklist_item',
    description:
      '新增或更新 AI-Center 项目的前置检查/待办项（按 label 不区分大小写去重更新）。适合记录已验证的启动命令、前置依赖或密钥存放位置（绝不要写密钥明文）。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: '项目根目录绝对路径' },
        label: { type: 'string', description: '待办/前置项名称（<=120字）' },
        value: { type: 'string', description: '可选：命令、路径或配置位置' },
        note: { type: 'string', description: '可选：补充说明或注意事项' },
        done: { type: 'boolean', description: '可选：是否已完成' },
      },
      required: ['projectPath', 'label'],
    },
  },
  {
    name: 'update_project_map',
    description:
      '更新被监控项目根目录下的 PROJECT_MAP.md（作为唯一事实来源），并立即同步到 AI-Center 看板与时间线。可传结构化字段（focus/overview/modules/nextSteps/blockers/decisions）或完整 markdown。严禁包含密钥或 Token 明文。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: '项目根目录绝对路径' },
        markdown: {
          type: 'string',
          description: '可选：直接传入完整的 PROJECT_MAP.md 原文（若提供则优先使用）',
        },
        stage: {
          type: 'string',
          enum: ['ready', 'wip', 'experiment', 'shelved'],
          description: '可选：项目阶段',
        },
        progress: { type: 'number', description: '可选：0-100 进度百分比' },
        focus: { type: 'string', description: '可选：当前聚焦的核心事项（一句话）' },
        overview: { type: 'string', description: '可选：一句话状态概述' },
        modules: {
          type: 'array',
          description: '可选：模块进展列表',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              status: { type: 'string', enum: ['done', 'in_progress', 'blocked', 'todo'] },
              detail: { type: 'string' },
            },
            required: ['name', 'status'],
          },
        },
        nextSteps: { type: 'array', items: { type: 'string' }, description: '可选：下一步列表' },
        blockers: { type: 'array', items: { type: 'string' }, description: '可选：当前阻塞列表' },
        decisions: { type: 'array', items: { type: 'string' }, description: '可选：关键决策/避坑列表' },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'report_runtime',
    description:
      '主动上报项目当前本地服务运行状态（running/stopped、访问地址或端口），无需依赖端口扫描。',
    inputSchema: {
      type: 'object',
      properties: {
        projectPath: { type: 'string', description: '项目根目录绝对路径' },
        status: { type: 'string', enum: ['running', 'stopped'] },
        url: { type: 'string', description: '可选：http(s) 访问地址' },
        port: { type: 'number', description: '可选：本地监听端口' },
        command: { type: 'string', description: '可选：启动命令' },
      },
      required: ['projectPath', 'status'],
    },
  },
] as const;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

async function callApi(
  serverUrl: string,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${serverUrl}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, data };
}

function textResult(text: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
  serverUrl = getServerUrl(),
): Promise<ToolResult> {
  const projectPath = typeof args.projectPath === 'string' ? args.projectPath.trim() : '';
  if (!projectPath) {
    return textResult('缺少必需参数 projectPath', true);
  }

  try {
    switch (name) {
      case 'get_project_context': {
        const { status, data } = await callApi(serverUrl, '/api/mcp/context', { path: projectPath });
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `请求失败 (${status})`), true);
        }
        return textResult(String(data.markdown ?? ''));
      }

      case 'report_progress': {
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (!content) return textResult('缺少必需参数 content', true);
        const { status, data } = await callApi(serverUrl, '/api/mcp/progress', {
          path: projectPath,
          content,
          ...(typeof args.pin === 'boolean' ? { pin: args.pin } : {}),
        });
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `上报失败 (${status})`), true);
        }
        return textResult(`已上报进展${data.pinned ? '并置顶' : ''}（noteId: ${String(data.noteId ?? '')}）。`);
      }

      case 'report_note': {
        const kind = typeof args.kind === 'string' ? args.kind : '';
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (!content || !['decision', 'milestone', 'abandon', 'progress'].includes(kind)) {
          return textResult('参数无效：需要合法的 kind 与非空 content', true);
        }
        const { status, data } = await callApi(serverUrl, '/api/mcp/note', {
          path: projectPath,
          kind,
          content,
        });
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `记录失败 (${status})`), true);
        }
        return textResult(`已记录 ${kind} 笔记（noteId: ${String(data.noteId ?? '')}）。`);
      }

      case 'report_checklist_item': {
        const label = typeof args.label === 'string' ? args.label.trim() : '';
        if (!label) return textResult('缺少必需参数 label', true);
        const { status, data } = await callApi(serverUrl, '/api/mcp/checklist', {
          path: projectPath,
          label,
          ...(typeof args.value === 'string' ? { value: args.value } : {}),
          ...(typeof args.note === 'string' ? { note: args.note } : {}),
          ...(typeof args.done === 'boolean' ? { done: args.done } : {}),
        });
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `更新待办失败 (${status})`), true);
        }
        return textResult(`已${data.updated ? '更新' : '添加'}前置待办「${label}」。`);
      }

      case 'update_project_map': {
        const body: Record<string, unknown> = { path: projectPath };
        for (const key of [
          'markdown',
          'stage',
          'progress',
          'focus',
          'overview',
          'modules',
          'nextSteps',
          'blockers',
          'decisions',
        ] as const) {
          if (args[key] !== undefined) {
            body[key] = args[key];
          }
        }
        const { status, data } = await callApi(serverUrl, '/api/mcp/project-map', body);
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `更新项目地图失败 (${status})`), true);
        }
        return textResult(
          `已更新 ${String(data.file ?? 'PROJECT_MAP.md')} 并同步到 AI-Center 看板。`,
        );
      }

      case 'report_runtime': {
        const statusVal = args.status === 'running' || args.status === 'stopped' ? args.status : null;
        if (!statusVal) return textResult('参数无效：status 必须是 running 或 stopped', true);
        const { status, data } = await callApi(serverUrl, '/api/runtime/report', {
          path: projectPath,
          status: statusVal,
          ...(typeof args.url === 'string' ? { url: args.url } : {}),
          ...(typeof args.port === 'number' ? { port: args.port } : {}),
          ...(typeof args.command === 'string' ? { command: args.command } : {}),
        });
        if (status === 404 && data.registered === false) {
          return textResult(String(data.error ?? '该项目尚未在 AI-Center 收录，已忽略。'));
        }
        if (status >= 400) {
          return textResult(String(data.error ?? `上报运行状态失败 (${status})`), true);
        }
        return textResult(`已更新项目运行状态为 ${statusVal}。`);
      }

      default:
        return textResult(`未知工具：${name}`, true);
    }
  } catch (err) {
    return textResult(
      `无法连接 AI-Center 服务（${serverUrl}）：${(err as Error).message}。请确认已运行 npm start。`,
      true,
    );
  }
}

export async function handleMcpRequest(
  req: JsonRpcRequest,
  serverUrl = getServerUrl(),
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const method = req.method ?? '';

  // Notifications have no id and expect no response
  if (req.id === undefined) {
    return null;
  }

  switch (method) {
    case 'initialize': {
      const requestedVersion =
        typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'ai-center',
            version: '0.1.0',
          },
        },
      };
    }

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

    case 'tools/call': {
      const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
      const rawArgs = req.params?.arguments;
      const toolArgs =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      const result = await callMcpTool(toolName, toolArgs, serverUrl);
      return { jsonrpc: '2.0', id, result };
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

function startStdioServer(): void {
  const serverUrl = getServerUrl();
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }

    void handleMcpRequest(parsed, serverUrl)
      .then((res) => {
        if (res) {
          process.stdout.write(`${JSON.stringify(res)}\n`);
        }
      })
      .catch((err) => {
        process.stderr.write(`[ai-center-mcp] error: ${(err as Error).message}\n`);
      });
  });

  rl.on('close', () => {
    process.exit(0);
  });
}

const isMain =
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'mcp.ts'))) ||
  (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'mcp.js')));

if (isMain) {
  startStdioServer();
}
