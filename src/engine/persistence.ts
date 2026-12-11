import type {
  AgentConfig,
  AgentExecutionLog,
  CanvasElement,
  ChatMessage,
  EdgeElement,
  ElementDiff,
  NodeElement,
  ToolExecutionRecord,
} from '../types/canvas';

const PROVIDER_KINDS: AgentConfig['provider'][] = ['deepseek', 'openai_compatible', 'mock'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return isFiniteNumber(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function normalizeShapeVariant(value: unknown): NodeElement['shapeVariant'] {
  return value === 'rect' || value === 'pill' || value === 'diamond' ? value : undefined;
}

function normalizeNode(raw: Record<string, unknown>): NodeElement | null {
  const id = asString(raw.id).trim();
  const type = raw.type;
  if (!id || (type !== 'shape' && type !== 'sticky' && type !== 'text')) return null;

  const now = Date.now();
  const defaults =
    type === 'sticky'
      ? { width: 180, height: 110, fill: '#fef08a', stroke: '#eab308', textColor: '#422006', fontSize: 14 }
      : type === 'text'
        ? { width: 200, height: 44, fill: 'transparent', stroke: 'transparent', textColor: '#0f172a', fontSize: 16 }
        : { width: 170, height: 76, fill: '#e0f2fe', stroke: '#0284c7', textColor: '#0c4a6e', fontSize: 14 };

  return {
    id,
    type,
    x: Math.max(0, asNumber(raw.x)),
    y: Math.max(0, asNumber(raw.y)),
    width: Math.max(1, asNumber(raw.width, defaults.width)),
    height: Math.max(1, asNumber(raw.height, defaults.height)),
    text: asString(raw.text),
    fill: asString(raw.fill, defaults.fill),
    stroke: asString(raw.stroke, defaults.stroke),
    textColor: asString(raw.textColor, defaults.textColor),
    fontSize: Math.max(12, Math.min(36, asNumber(raw.fontSize, defaults.fontSize))),
    shapeVariant: type === 'shape' ? normalizeShapeVariant(raw.shapeVariant) || 'rect' : undefined,
    createdAt: asNumber(raw.createdAt, now),
    updatedAt: asNumber(raw.updatedAt, now),
  };
}

function normalizeEdge(raw: Record<string, unknown>): EdgeElement | null {
  const id = asString(raw.id).trim();
  const fromId = asString(raw.fromId).trim();
  const toId = asString(raw.toId).trim();
  if (!id || !fromId || !toId) return null;

  const now = Date.now();
  return {
    id,
    type: 'edge',
    fromId,
    toId,
    label: typeof raw.label === 'string' ? raw.label : undefined,
    stroke: asString(raw.stroke, '#64748b'),
    createdAt: asNumber(raw.createdAt, now),
    updatedAt: asNumber(raw.updatedAt, now),
  };
}

/**
 * 只保留结构合法的元素，并去重 ID。
 * 非法输入返回空数组，由调用方决定是否回退到样例画布。
 */
export function normalizeElements(raw: unknown): CanvasElement[] {
  if (!Array.isArray(raw)) return [];

  const result: CanvasElement[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const element = item.type === 'edge' ? normalizeEdge(item) : normalizeNode(item);
    if (!element || seen.has(element.id)) continue;
    seen.add(element.id);
    result.push(element);
  }
  return result;
}

export function normalizeSelectedIds(raw: unknown, elements: CanvasElement[]): string[] {
  if (!Array.isArray(raw)) return [];
  const existingIds = new Set(elements.map((element) => element.id));
  return Array.from(
    new Set(raw.filter((id): id is string => typeof id === 'string' && existingIds.has(id)))
  );
}

function normalizeDiff(raw: unknown): ElementDiff | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    addedIds: asStringArray(raw.addedIds),
    updatedIds: asStringArray(raw.updatedIds),
    deletedIds: asStringArray(raw.deletedIds),
    summary: asString(raw.summary),
  };
}

function normalizeToolRecords(raw: unknown): ToolExecutionRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (!isRecord(item)) return [];
    const status =
      item.status === 'success' ||
      item.status === 'error' ||
      item.status === 'pending_confirmation' ||
      item.status === 'rejected'
        ? item.status
        : 'error';
    return [
      {
        id: asString(item.id, `record_${index}`),
        toolName: asString(item.toolName, 'unknown'),
        args: isRecord(item.args) ? item.args : {},
        status,
        message: asString(item.message),
        affectedIds: asStringArray(item.affectedIds),
        errorCode: typeof item.errorCode === 'string' ? item.errorCode : undefined,
      },
    ];
  });
}

export function normalizeLogs(raw: unknown): AgentExecutionLog[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (!isRecord(item)) return [];
    const id = asString(item.id, `log_${index}`);
    return [
      {
        id,
        timestamp: asNumber(item.timestamp, Date.now()),
        provider: asString(item.provider, 'unknown'),
        model: asString(item.model, 'unknown'),
        userPrompt: asString(item.userPrompt),
        assistantReply: asString(item.assistantReply),
        contextMode: item.contextMode === 'summary_clipped' ? 'summary_clipped' : 'full',
        contextStats: asString(item.contextStats),
        toolRecords: normalizeToolRecords(item.toolRecords),
        diff: normalizeDiff(item.diff),
        beforeSnapshot: Array.isArray(item.beforeSnapshot)
          ? normalizeElements(item.beforeSnapshot)
          : undefined,
        undone: item.undone === true,
      } satisfies AgentExecutionLog,
    ];
  });
}

export function normalizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (!isRecord(item)) return [];
    const role = item.role === 'user' || item.role === 'assistant' || item.role === 'system'
      ? item.role
      : 'assistant';
    return [
      {
        id: asString(item.id, `msg_${index}`),
        role,
        content: asString(item.content),
        timestamp: asNumber(item.timestamp, Date.now()),
        referencedIds: Array.isArray(item.referencedIds)
          ? asStringArray(item.referencedIds)
          : undefined,
        toolRecords: Array.isArray(item.toolRecords)
          ? normalizeToolRecords(item.toolRecords)
          : undefined,
        logId: typeof item.logId === 'string' ? item.logId : undefined,
      } satisfies ChatMessage,
    ];
  });
}

export function normalizeConfig(raw: unknown, fallback: AgentConfig): AgentConfig {
  if (!isRecord(raw)) return fallback;
  const provider = PROVIDER_KINDS.includes(raw.provider as AgentConfig['provider'])
    ? (raw.provider as AgentConfig['provider'])
    : fallback.provider;
  return {
    provider,
    apiKey: asString(raw.apiKey, fallback.apiKey),
    baseUrl: asString(raw.baseUrl, fallback.baseUrl),
    model: asString(raw.model, fallback.model),
  };
}

/** 读取原始 JSON；缺失或损坏时返回 undefined，由调用方决定回退策略。 */
export function readJson(key: string): unknown | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

/** 写入失败（如 QuotaExceededError）不抛异常，返回 false 让 UI 仍可继续使用。 */
export function safeSetJson(key: string, value: unknown): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn('[agent-canvas] 本地持久化失败，已退化为当前会话内存状态。', error);
    return false;
  }
}
