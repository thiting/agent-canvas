import type {
  AgentExecutionLog,
  CanvasElement,
  EdgeElement,
  ElementDiff,
  NodeElement,
  PendingConfirmation,
  ShapeVariant,
  ToolExecutionRecord,
} from '../types/canvas';

export const MIN_COORD = 0;
export const MAX_COORD = 4000;
export const MIN_WIDTH = 40;
export const MAX_WIDTH = 1200;
export const MIN_HEIGHT = 28;
export const MAX_HEIGHT = 1000;
export const MAX_TEXT_LENGTH = 4000;
export const MAX_LABEL_LENGTH = 200;
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const STORAGE_KEYS = {
  ELEMENTS: 'agent_canvas_elements_v1',
  SELECTED: 'agent_canvas_selected_v1',
  LOGS: 'agent_canvas_logs_v1',
  MESSAGES: 'agent_canvas_messages_v1',
  CONFIG: 'agent_canvas_config_v1',
};

export interface ToolProtocolSpec {
  name: string;
  description: string;
  successContract: string;
  failureConditions: string[];
  parameters: Record<string, unknown>;
}

/**
 * 5 个可替换协议画布改写工具定义（可直接传给 OpenAI-compatible Function Calling）
 */
export const CANVAS_TOOL_SPECS: ToolProtocolSpec[] = [
  {
    name: 'create_elements',
    description:
      '在画布上创建一个或多个节点元素（shape 图形、sticky 便签、text 纯文本）。创建后画布会立即更新。',
    successContract: '返回成功创建的每个元素 ID 列表及摘要信息。',
    failureConditions: [
      '工具参数不是 JSON 对象 (INVALID_ARGS)',
      'elements 数组为空 (EMPTY_ARGS)',
      'elements 数组项不是对象 (INVALID_ITEM)',
      '指定 id 与现有画布或同批次其他元素重复 (DUPLICATE_ID)',
      'id 不是 1~64 位字母/数字/下划线/短横线 (INVALID_ID)',
      '坐标 x/y 非法（非有限数字、小于 0 或大于 4000）(INVALID_COORDS)',
      '尺寸 width/height 非法（宽<40或>1200，高<28或>1000）(INVALID_SIZE)',
      '文本 text 为空或仅包含空白字符 (EMPTY_TEXT)',
      '文本 text 超过 4000 字符 (TEXT_TOO_LONG)',
      'type 不是 shape / sticky / text 之一 (INVALID_TYPE)',
    ],
    parameters: {
      type: 'object',
      properties: {
        elements: {
          type: 'array',
          description: '要创建的元素数组',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选自定义 ID（如 node_1），不能重复' },
              type: { type: 'string', enum: ['shape', 'sticky', 'text'] },
              x: { type: 'number', description: '左上角 X 坐标 (0 ~ 4000)' },
              y: { type: 'number', description: '左上角 Y 坐标 (0 ~ 4000)' },
              width: { type: 'number', description: '宽度 (40 ~ 1200)' },
              height: { type: 'number', description: '高度 (28 ~ 1000)' },
              text: { type: 'string', description: '元素文本内容，不能为空' },
              fill: { type: 'string', description: '背景填充色十六进制，如 #e0f2fe' },
              stroke: { type: 'string', description: '边框颜色，如 #0284c7' },
              shapeVariant: { type: 'string', enum: ['rect', 'pill', 'diamond'] },
              fontSize: { type: 'number', description: '字体大小 (12 ~ 36)' },
            },
            required: ['type', 'x', 'y', 'text'],
          },
        },
      },
      required: ['elements'],
    },
  },
  {
    name: 'update_elements',
    description: '批量修改已有元素的文本、位置、大小或样式。不会创建新元素。',
    successContract: '返回成功更新的元素 ID 列表。',
    failureConditions: [
      '工具参数不是 JSON 对象 (INVALID_ARGS)',
      'updates 数组为空 (EMPTY_ARGS)',
      'updates 数组项不是对象 (INVALID_ITEM)',
      '目标 id 在画布上不存在 (NOT_FOUND)',
      '尝试传入空文本 text (EMPTY_TEXT)',
      '文本或连线 label 过长 (TEXT_TOO_LONG)',
      '新坐标或尺寸越界/非法 (INVALID_COORDS / INVALID_SIZE)',
    ],
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '目标元素 ID' },
              text: { type: 'string', description: '新文本，不能为空' },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              fill: { type: 'string' },
              stroke: { type: 'string' },
              textColor: { type: 'string' },
              fontSize: { type: 'number' },
              label: { type: 'string', description: '当目标是 edge 连线时可更新连线标签' },
            },
            required: ['id'],
          },
        },
      },
      required: ['updates'],
    },
  },
  {
    name: 'delete_elements',
    description: '删除指定 ID 的元素；若删除节点，会自动清理与该节点相连的连线。',
    successContract: '返回被删除的元素 ID（含级联清理的连线 ID）。',
    failureConditions: [
      'ids 数组为空',
      '任一指定的 id 不存在 (NOT_FOUND)',
    ],
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要删除的元素 ID 列表',
        },
      },
      required: ['ids'],
    },
  },
  {
    name: 'connect_elements',
    description: '在两个已有节点之间创建一条有向连线（edge）。',
    successContract: '返回新建连线的 ID 及起止节点信息。',
    failureConditions: [
      '工具参数不是 JSON 对象 (INVALID_ARGS)',
      'connections 数组为空 (EMPTY_ARGS)',
      'connections 数组项不是对象 (INVALID_ITEM)',
      'fromId 或 toId 不存在或不是节点类型 (NOT_FOUND)',
      'fromId 与 toId 相同（禁止自环）(SELF_EDGE)',
      '相同方向的连线已存在 (DUPLICATE_EDGE)',
      '指定 id 重复或格式非法 (DUPLICATE_ID / INVALID_ID)',
      '连线 label 超过 200 字符 (TEXT_TOO_LONG)',
    ],
    parameters: {
      type: 'object',
      properties: {
        connections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选连线 ID' },
              fromId: { type: 'string' },
              toId: { type: 'string' },
              label: { type: 'string', description: '可选连线说明文字' },
              stroke: { type: 'string', description: '可选连线颜色' },
            },
            required: ['fromId', 'toId'],
          },
        },
      },
      required: ['connections'],
    },
  },
  {
    name: 'layout_elements',
    description:
      '自动整理指定节点（或全部节点）的坐标布局，支持分层（如整理成三层架构/流程图）或网格排列，避免重叠。',
    successContract: '返回重新排布后的节点 ID 列表和布局方式。',
    failureConditions: [
      '指定 targetIds 中有不存在的节点 (NOT_FOUND)',
      '参与布局的节点数量为 0 (EMPTY_TARGET)',
      'mode 不是 layers / grid / row 之一 (INVALID_MODE)',
      'layers 模式下 groups 指定了 targetIds 之外的节点 (INVALID_GROUPS)',
      '布局结果超出画布范围 (LAYOUT_OUT_OF_BOUNDS)',
    ],
    parameters: {
      type: 'object',
      properties: {
        targetIds: {
          type: 'array',
          items: { type: 'string' },
          description: '需要重排的节点 ID 列表；若省略或为空则表示整理当前全部节点',
        },
        mode: {
          type: 'string',
          enum: ['layers', 'grid', 'row'],
          description: 'layers=按语义或连线分层排列；grid=整齐网格；row=单行流式排列',
        },
        groups: {
          type: 'array',
          description: '可选（仅 layers 模式）：按从上到下的层级显式指定每层包含的节点 ID 数组，例如 [[id1,id2],[id3],[id4]]',
          items: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        startX: { type: 'number', description: '起始左上角 X，默认 100' },
        startY: { type: 'number', description: '起始左上角 Y，默认 80' },
      },
      required: ['mode'],
    },
  },
];

let uidCounter = 1;
export function generateId(prefix = 'el', existingIds?: Iterable<string>): string {
  const existing = existingIds ? new Set(existingIds) : null;
  let id: string;
  do {
    uidCounter += 1;
    id = `${prefix}_${Date.now().toString(36).slice(-4)}${uidCounter}`;
  } while (existing?.has(id));
  return id;
}

/**
 * 把未知值收敛成普通对象；数组、null、原始值都视为非法工具参数。
 * 这一步是工具协议的第一道防线，避免畸形模型输出让 Runtime 直接抛异常。
 */
function toPlainRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isNodeElement(el: CanvasElement): el is NodeElement {
  return el.type !== 'edge';
}

export function isEdgeElement(el: CanvasElement): el is EdgeElement {
  return el.type === 'edge';
}

function isValidNumber(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function defaultStyleForType(type: 'shape' | 'sticky' | 'text') {
  if (type === 'sticky') {
    return {
      width: 180,
      height: 110,
      fill: '#fef08a',
      stroke: '#eab308',
      textColor: '#422006',
      fontSize: 14,
    };
  }
  if (type === 'text') {
    return {
      width: 200,
      height: 44,
      fill: 'transparent',
      stroke: 'transparent',
      textColor: '#0f172a',
      fontSize: 16,
    };
  }
  return {
    width: 170,
    height: 76,
    fill: '#e0f2fe',
    stroke: '#0284c7',
    textColor: '#0c4a6e',
    fontSize: 14,
    shapeVariant: 'rect' as ShapeVariant,
  };
}

export interface BatchExecutionResult {
  nextElements: CanvasElement[];
  records: ToolExecutionRecord[];
  diff: ElementDiff;
  anySuccess: boolean;
}

/**
 * 在当前画布快照基础上，严格校验并顺序执行一组工具调用。
 * 单个工具校验失败不会污染画布，返回错误码与原因；合法工具会立即生效。
 */
export function executeToolCallsBatch(
  initialElements: CanvasElement[],
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>
): BatchExecutionResult {
  let working: CanvasElement[] = initialElements.map((el) => ({ ...el }));
  const records: ToolExecutionRecord[] = [];
  const addedIds = new Set<string>();
  const updatedIds = new Set<string>();
  const deletedIds = new Set<string>();

  for (const call of toolCalls) {
    const res = executeSingleTool(working, call.id, call.name, call.args);
    records.push(res.record);
    if (res.record.status === 'success') {
      working = res.nextElements;
      res.added.forEach((id) => addedIds.add(id));
      res.updated.forEach((id) => {
        if (!addedIds.has(id)) updatedIds.add(id);
      });
      res.deleted.forEach((id) => {
        addedIds.delete(id);
        updatedIds.delete(id);
        deletedIds.add(id);
      });
    }
  }

  const diffParts: string[] = [];
  if (addedIds.size > 0) diffParts.push(`新增 ${addedIds.size} 个元素`);
  if (updatedIds.size > 0) diffParts.push(`更新 ${updatedIds.size} 个元素`);
  if (deletedIds.size > 0) diffParts.push(`删除 ${deletedIds.size} 个元素`);

  return {
    nextElements: working,
    records,
    diff: {
      addedIds: Array.from(addedIds),
      updatedIds: Array.from(updatedIds),
      deletedIds: Array.from(deletedIds),
      summary: diffParts.length > 0 ? diffParts.join('，') : '画布未发生实质改动',
    },
    anySuccess: records.some((r) => r.status === 'success'),
  };
}

interface SingleExecResult {
  nextElements: CanvasElement[];
  record: ToolExecutionRecord;
  added: string[];
  updated: string[];
  deleted: string[];
}

function failRecord(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  errorCode: string,
  message: string,
  current: CanvasElement[]
): SingleExecResult {
  return {
    nextElements: current,
    record: {
      id,
      toolName,
      args,
      status: 'error',
      errorCode,
      message,
      affectedIds: [],
    },
    added: [],
    updated: [],
    deleted: [],
  };
}

function executeSingleTool(
  current: CanvasElement[],
  callId: string,
  name: string,
  argsInput: unknown
): SingleExecResult {
  const args = toPlainRecord(argsInput);
  if (!args) {
    return failRecord(callId, name, {}, 'INVALID_ARGS', `${name} 失败：工具参数必须是 JSON 对象。`, current);
  }

  const now = Date.now();
  const byId = new Map(current.map((e) => [e.id, e]));

  if (name === 'create_elements') {
    const rawList = args.elements;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return failRecord(callId, name, args, 'EMPTY_ARGS', 'create_elements 失败：elements 不能为空数组。', current);
    }

    const toAdd: NodeElement[] = [];
    const seenIds = new Set<string>(byId.keys());

    for (let i = 0; i < rawList.length; i++) {
      const item = toPlainRecord(rawList[i]);
      if (!item) {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_ITEM',
          `第 ${i + 1} 个元素必须是对象。`,
          current
        );
      }
      const type = item.type;
      if (type !== 'shape' && type !== 'sticky' && type !== 'text') {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_TYPE',
          `第 ${i + 1} 个元素类型非法：仅支持 shape、sticky、text。`,
          current
        );
      }

      const explicitId = typeof item.id === 'string' ? item.id.trim() : '';
      if (explicitId && !ID_PATTERN.test(explicitId)) {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_ID',
          `元素 ID "${explicitId}" 非法：仅允许 1~64 位字母、数字、下划线或短横线。`,
          current
        );
      }
      const id = explicitId || generateId(type, seenIds);
      if (seenIds.has(id)) {
        return failRecord(
          callId,
          name,
          args,
          'DUPLICATE_ID',
          `创建失败：元素 ID "${id}" 重复，已拒绝写入画布。`,
          current
        );
      }
      seenIds.add(id);

      const x = item.x;
      const y = item.y;
      if (!isValidNumber(x) || !isValidNumber(y) || x < MIN_COORD || x > MAX_COORD || y < MIN_COORD || y > MAX_COORD) {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_COORDS',
          `元素 "${id}" 坐标非法 (x=${String(x)}, y=${String(y)})，允许范围 [${MIN_COORD}, ${MAX_COORD}]。`,
          current
        );
      }

      const defaults = defaultStyleForType(type);
      const width = item.width === undefined ? defaults.width : item.width;
      const height = item.height === undefined ? defaults.height : item.height;
      if (
        !isValidNumber(width) ||
        !isValidNumber(height) ||
        width < MIN_WIDTH ||
        width > MAX_WIDTH ||
        height < MIN_HEIGHT ||
        height > MAX_HEIGHT
      ) {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_SIZE',
          `元素 "${id}" 尺寸非法 (w=${String(width)}, h=${String(height)})。`,
          current
        );
      }

      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (!text) {
        return failRecord(
          callId,
          name,
          args,
          'EMPTY_TEXT',
          `元素 "${id}" 文本为空，不允许创建空白内容节点。`,
          current
        );
      }
      if (text.length > MAX_TEXT_LENGTH) {
        return failRecord(
          callId,
          name,
          args,
          'TEXT_TOO_LONG',
          `元素 "${id}" 文本过长（${text.length} 字符），最多 ${MAX_TEXT_LENGTH} 字符。`,
          current
        );
      }

      const fontSize = isValidNumber(item.fontSize) ? Math.min(36, Math.max(12, item.fontSize)) : defaults.fontSize;
      const shapeVariant =
        item.shapeVariant === 'pill' || item.shapeVariant === 'diamond' || item.shapeVariant === 'rect'
          ? item.shapeVariant
          : defaults.shapeVariant;

      toAdd.push({
        id,
        type,
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
        text,
        fill: typeof item.fill === 'string' && item.fill.trim() ? item.fill.trim() : defaults.fill,
        stroke: typeof item.stroke === 'string' && item.stroke.trim() ? item.stroke.trim() : defaults.stroke,
        textColor:
          typeof item.textColor === 'string' && item.textColor.trim() ? item.textColor.trim() : defaults.textColor,
        fontSize,
        shapeVariant: type === 'shape' ? shapeVariant : undefined,
        createdAt: now,
        updatedAt: now,
      });
    }

    const added = toAdd.map((e) => e.id);
    return {
      nextElements: [...current, ...toAdd],
      record: {
        id: callId,
        toolName: name,
        args,
        status: 'success',
        message: `成功创建 ${added.length} 个元素：${added.join(', ')}`,
        affectedIds: added,
      },
      added,
      updated: [],
      deleted: [],
    };
  }

  if (name === 'update_elements') {
    const rawList = args.updates;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return failRecord(callId, name, args, 'EMPTY_ARGS', 'update_elements 失败：updates 不能为空数组。', current);
    }

    const nextMap = new Map(current.map((e) => [e.id, { ...e }]));
    const updated: string[] = [];

    for (const itemRaw of rawList) {
      const item = toPlainRecord(itemRaw);
      if (!item) {
        return failRecord(callId, name, args, 'INVALID_ITEM', 'updates 中的每一项必须是对象。', current);
      }
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const target = nextMap.get(id);
      if (!target) {
        return failRecord(callId, name, args, 'NOT_FOUND', `更新失败：找不到元素 ID "${id}"。`, current);
      }

      if (isEdgeElement(target)) {
        if (item.label !== undefined) {
          if (typeof item.label !== 'string') {
            return failRecord(callId, name, args, 'INVALID_TEXT', `连线 "${id}" 的 label 必须是字符串。`, current);
          }
          const nextLabel = item.label.trim();
          if (nextLabel.length > MAX_LABEL_LENGTH) {
            return failRecord(
              callId,
              name,
              args,
              'TEXT_TOO_LONG',
              `连线 "${id}" 的 label 过长（${nextLabel.length} 字符），最多 ${MAX_LABEL_LENGTH} 字符。`,
              current
            );
          }
          target.label = nextLabel;
        }
        if (typeof item.stroke === 'string' && item.stroke.trim()) {
          target.stroke = item.stroke.trim();
        }
        target.updatedAt = now;
        updated.push(id);
        continue;
      }

      if (item.text !== undefined) {
        if (typeof item.text !== 'string' || !item.text.trim()) {
          return failRecord(
            callId,
            name,
            args,
            'EMPTY_TEXT',
            `更新失败：元素 "${id}" 的新文本不能为空。`,
            current
          );
        }
        const nextText = item.text.trim();
        if (nextText.length > MAX_TEXT_LENGTH) {
          return failRecord(
            callId,
            name,
            args,
            'TEXT_TOO_LONG',
            `更新失败：元素 "${id}" 文本过长（${nextText.length} 字符），最多 ${MAX_TEXT_LENGTH} 字符。`,
            current
          );
        }
        target.text = nextText;
      }

      if (item.x !== undefined) {
        if (!isValidNumber(item.x) || item.x < MIN_COORD || item.x > MAX_COORD) {
          return failRecord(callId, name, args, 'INVALID_COORDS', `元素 "${id}" X 坐标非法: ${String(item.x)}`, current);
        }
        target.x = Math.round(item.x);
      }
      if (item.y !== undefined) {
        if (!isValidNumber(item.y) || item.y < MIN_COORD || item.y > MAX_COORD) {
          return failRecord(callId, name, args, 'INVALID_COORDS', `元素 "${id}" Y 坐标非法: ${String(item.y)}`, current);
        }
        target.y = Math.round(item.y);
      }
      if (item.width !== undefined) {
        if (!isValidNumber(item.width) || item.width < MIN_WIDTH || item.width > MAX_WIDTH) {
          return failRecord(callId, name, args, 'INVALID_SIZE', `元素 "${id}" 宽度非法: ${String(item.width)}`, current);
        }
        target.width = Math.round(item.width);
      }
      if (item.height !== undefined) {
        if (!isValidNumber(item.height) || item.height < MIN_HEIGHT || item.height > MAX_HEIGHT) {
          return failRecord(callId, name, args, 'INVALID_SIZE', `元素 "${id}" 高度非法: ${String(item.height)}`, current);
        }
        target.height = Math.round(item.height);
      }

      if (typeof item.fill === 'string' && item.fill.trim()) target.fill = item.fill.trim();
      if (typeof item.stroke === 'string' && item.stroke.trim()) target.stroke = item.stroke.trim();
      if (typeof item.textColor === 'string' && item.textColor.trim()) target.textColor = item.textColor.trim();
      if (isValidNumber(item.fontSize)) target.fontSize = Math.min(36, Math.max(12, item.fontSize));
      target.updatedAt = now;
      updated.push(id);
    }

    return {
      nextElements: Array.from(nextMap.values()),
      record: {
        id: callId,
        toolName: name,
        args,
        status: 'success',
        message: `成功更新 ${updated.length} 个元素：${updated.join(', ')}`,
        affectedIds: updated,
      },
      added: [],
      updated,
      deleted: [],
    };
  }

  if (name === 'delete_elements') {
    const rawIds = args.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return failRecord(callId, name, args, 'EMPTY_ARGS', 'delete_elements 失败：ids 不能为空。', current);
    }

    const toDelete = new Set<string>();
    for (const rawId of rawIds) {
      const id = typeof rawId === 'string' ? rawId.trim() : '';
      if (!byId.has(id)) {
        return failRecord(callId, name, args, 'NOT_FOUND', `删除失败：找不到元素 ID "${id}"。`, current);
      }
      toDelete.add(id);
    }

    // 级联清理关联连线
    for (const el of current) {
      if (isEdgeElement(el) && (toDelete.has(el.fromId) || toDelete.has(el.toId))) {
        toDelete.add(el.id);
      }
    }

    const deleted = Array.from(toDelete);
    return {
      nextElements: current.filter((el) => !toDelete.has(el.id)),
      record: {
        id: callId,
        toolName: name,
        args,
        status: 'success',
        message: `已删除 ${deleted.length} 个元素（含关联连线）：${deleted.join(', ')}`,
        affectedIds: deleted,
      },
      added: [],
      updated: [],
      deleted,
    };
  }

  if (name === 'connect_elements') {
    const rawList = args.connections;
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return failRecord(callId, name, args, 'EMPTY_ARGS', 'connect_elements 失败：connections 不能为空。', current);
    }

    const seenIds = new Set(byId.keys());
    const existingPairs = new Set(
      current.filter(isEdgeElement).map((e) => `${e.fromId}->${e.toId}`)
    );
    const toAdd: EdgeElement[] = [];

    for (const raw of rawList) {
      const item = toPlainRecord(raw);
      if (!item) {
        return failRecord(callId, name, args, 'INVALID_ITEM', 'connections 中的每一项必须是对象。', current);
      }
      const fromId = typeof item.fromId === 'string' ? item.fromId.trim() : '';
      const toId = typeof item.toId === 'string' ? item.toId.trim() : '';

      const fromEl = byId.get(fromId);
      const toEl = byId.get(toId);
      if (!fromEl || !isNodeElement(fromEl)) {
        return failRecord(callId, name, args, 'NOT_FOUND', `连线失败：起点节点 "${fromId}" 不存在。`, current);
      }
      if (!toEl || !isNodeElement(toEl)) {
        return failRecord(callId, name, args, 'NOT_FOUND', `连线失败：终点节点 "${toId}" 不存在。`, current);
      }
      if (fromId === toId) {
        return failRecord(callId, name, args, 'SELF_EDGE', `连线失败：节点 "${fromId}" 不能自己连自己。`, current);
      }

      const pairKey = `${fromId}->${toId}`;
      if (existingPairs.has(pairKey)) {
        return failRecord(callId, name, args, 'DUPLICATE_EDGE', `连线失败：${fromId} -> ${toId} 已存在。`, current);
      }
      existingPairs.add(pairKey);

      const explicitId = typeof item.id === 'string' ? item.id.trim() : '';
      if (explicitId && !ID_PATTERN.test(explicitId)) {
        return failRecord(
          callId,
          name,
          args,
          'INVALID_ID',
          `连线 ID "${explicitId}" 非法：仅允许 1~64 位字母、数字、下划线或短横线。`,
          current
        );
      }
      const id = explicitId || generateId('edge', seenIds);
      if (seenIds.has(id)) {
        return failRecord(callId, name, args, 'DUPLICATE_ID', `连线失败：ID "${id}" 重复。`, current);
      }
      seenIds.add(id);

      const label = typeof item.label === 'string' ? item.label.trim() : undefined;
      if (label && label.length > MAX_LABEL_LENGTH) {
        return failRecord(
          callId,
          name,
          args,
          'TEXT_TOO_LONG',
          `连线标签过长（${label.length} 字符），最多 ${MAX_LABEL_LENGTH} 字符。`,
          current
        );
      }

      toAdd.push({
        id,
        type: 'edge',
        fromId,
        toId,
        label,
        stroke: typeof item.stroke === 'string' && item.stroke.trim() ? item.stroke.trim() : '#64748b',
        createdAt: now,
        updatedAt: now,
      });
    }

    const added = toAdd.map((e) => e.id);
    return {
      nextElements: [...current, ...toAdd],
      record: {
        id: callId,
        toolName: name,
        args,
        status: 'success',
        message: `成功创建 ${added.length} 条连线：${added.join(', ')}`,
        affectedIds: added,
      },
      added,
      updated: [],
      deleted: [],
    };
  }

  if (name === 'layout_elements') {
    const mode = args.mode;
    if (mode !== 'layers' && mode !== 'grid' && mode !== 'row') {
      return failRecord(callId, name, args, 'INVALID_MODE', `布局失败：不支持的 mode "${String(mode)}"。`, current);
    }

    const allNodes = current.filter(isNodeElement);
    let targetNodes: NodeElement[];

    if (Array.isArray(args.targetIds) && args.targetIds.length > 0) {
      targetNodes = [];
      for (const rawId of args.targetIds) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        const found = byId.get(id);
        if (!found || !isNodeElement(found)) {
          return failRecord(callId, name, args, 'NOT_FOUND', `布局失败：找不到节点 "${id}"。`, current);
        }
        targetNodes.push(found);
      }
    } else {
      targetNodes = allNodes;
    }

    if (targetNodes.length === 0) {
      return failRecord(callId, name, args, 'EMPTY_TARGET', '布局失败：画布上没有可整理的节点。', current);
    }

    const startX = isValidNumber(args.startX) ? Math.max(40, Math.min(2000, args.startX)) : 90;
    const startY = isValidNumber(args.startY) ? Math.max(40, Math.min(2000, args.startY)) : 70;
    const targetIdSet = new Set(targetNodes.map((n) => n.id));
    const positionUpdates = new Map<string, { x: number; y: number }>();

    if (mode === 'row') {
      let cursorX = startX;
      for (const node of targetNodes) {
        positionUpdates.set(node.id, { x: Math.round(cursorX), y: Math.round(startY) });
        cursorX += node.width + 56;
      }
    } else if (mode === 'grid') {
      const cols = Math.max(2, Math.ceil(Math.sqrt(targetNodes.length)));
      const gapX = 56;
      const gapY = 56;
      let col = 0;
      let row = 0;
      const colWidth = Math.max(...targetNodes.map((n) => n.width), 180);
      const rowHeight = Math.max(...targetNodes.map((n) => n.height), 90);
      for (const node of targetNodes) {
        positionUpdates.set(node.id, {
          x: Math.round(startX + col * (colWidth + gapX)),
          y: Math.round(startY + row * (rowHeight + gapY)),
        });
        col += 1;
        if (col >= cols) {
          col = 0;
          row += 1;
        }
      }
    } else {
      // layers 模式：优先用显式 groups，否则根据拓扑层级（入度）+ Y 坐标聚类自动分层
      let layers: NodeElement[][] = [];
      if (Array.isArray(args.groups) && args.groups.length > 0) {
        const assigned = new Set<string>();
        for (const grp of args.groups) {
          if (!Array.isArray(grp)) continue;
          const layerNodes: NodeElement[] = [];
          for (const rawId of grp) {
            const id = typeof rawId === 'string' ? rawId.trim() : '';
            const found = byId.get(id);
            if (!found || !isNodeElement(found)) {
              return failRecord(callId, name, args, 'NOT_FOUND', `分层参数非法：节点 "${id}" 不存在。`, current);
            }
            if (!targetIdSet.has(id)) {
              return failRecord(
                callId,
                name,
                args,
                'INVALID_GROUPS',
                `分层参数非法：节点 "${id}" 不在 targetIds 中，已拒绝执行以避免移动未选中节点。`,
                current
              );
            }
            if (!assigned.has(id)) {
              assigned.add(id);
              layerNodes.push(found);
            }
          }
          if (layerNodes.length > 0) layers.push(layerNodes);
        }
        const leftovers = targetNodes.filter((n) => !assigned.has(n.id));
        if (leftovers.length > 0) layers.push(leftovers);
      } else {
        layers = computeAutoLayers(targetNodes, current.filter(isEdgeElement), targetIdSet);
      }

      const layerGapY = 72;
      const nodeGapX = 48;
      let cursorY = startY;

      const layerWidths = layers.map(
        (layer) => layer.reduce((acc, n) => acc + n.width, 0) + Math.max(0, layer.length - 1) * nodeGapX
      );
      const maxLayerWidth = Math.max(...layerWidths, 0);

      layers.forEach((layer, idx) => {
        const lw = layerWidths[idx];
        let cursorX = startX + Math.max(0, (maxLayerWidth - lw) / 2);
        const maxH = Math.max(...layer.map((n) => n.height), 80);
        for (const node of layer) {
          positionUpdates.set(node.id, {
            x: Math.round(cursorX),
            y: Math.round(cursorY),
          });
          cursorX += node.width + nodeGapX;
        }
        cursorY += maxH + layerGapY;
      });
    }

    // 逐个节点 clamp 会把越界节点挤到同一个边界上，反而制造重叠。
    // 因此先整体校验布局结果，超出画布域时明确失败，让 Agent/用户缩小间距或换布局。
    for (const node of targetNodes) {
      const pos = positionUpdates.get(node.id);
      if (
        pos &&
        (pos.x < MIN_COORD ||
          pos.y < MIN_COORD ||
          pos.x + node.width > MAX_COORD ||
          pos.y + node.height > MAX_COORD)
      ) {
        return failRecord(
          callId,
          name,
          args,
          'LAYOUT_OUT_OF_BOUNDS',
          `布局结果超出画布范围：节点 "${node.id}" 将位于 (${pos.x}, ${pos.y})，尺寸 ${node.width}x${node.height}，允许范围 [${MIN_COORD}, ${MAX_COORD}]。`,
          current
        );
      }
    }

    const nextElements = current.map((el) => {
      const pos = positionUpdates.get(el.id);
      if (!pos || !isNodeElement(el)) return el;
      return {
        ...el,
        x: Math.min(MAX_COORD, Math.max(MIN_COORD, pos.x)),
        y: Math.min(MAX_COORD, Math.max(MIN_COORD, pos.y)),
        updatedAt: now,
      };
    });

    const updated = Array.from(positionUpdates.keys());
    return {
      nextElements,
      record: {
        id: callId,
        toolName: name,
        args,
        status: 'success',
        message: `已按 "${mode}" 模式整理 ${updated.length} 个节点的布局。`,
        affectedIds: updated,
      },
      added: [],
      updated,
      deleted: [],
    };
  }

  return failRecord(callId, name, args, 'UNKNOWN_TOOL', `未知工具：${name}`, current);
}

function computeAutoLayers(
  nodes: NodeElement[],
  edges: EdgeElement[],
  targetIdSet: Set<string>
): NodeElement[][] {
  const relevantEdges = edges.filter((e) => targetIdSet.has(e.fromId) && targetIdSet.has(e.toId));
  if (relevantEdges.length === 0) {
    // 无连线时，按当前 y 坐标相近或均分最多 3 层排列
    const sorted = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x);
    if (sorted.length <= 3) return sorted.map((n) => [n]);
    const layerCount = Math.min(3, Math.ceil(sorted.length / 2));
    const perLayer = Math.ceil(sorted.length / layerCount);
    const result: NodeElement[][] = [];
    for (let i = 0; i < sorted.length; i += perLayer) {
      result.push(sorted.slice(i, i + perLayer));
    }
    return result;
  }

  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const level = new Map<string, number>();
  nodes.forEach((n) => {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
    level.set(n.id, 0);
  });

  for (const e of relevantEdges) {
    adj.get(e.fromId)?.push(e.toId);
    inDegree.set(e.toId, (inDegree.get(e.toId) || 0) + 1);
  }

  const queue: string[] = [];
  inDegree.forEach((deg, id) => {
    if (deg === 0) queue.push(id);
  });

  const processed = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    processed.add(curr);
    const currLv = level.get(curr) || 0;
    for (const nxt of adj.get(curr) || []) {
      level.set(nxt, Math.max(level.get(nxt) || 0, currLv + 1));
      const nextDeg = (inDegree.get(nxt) || 1) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) queue.push(nxt);
    }
  }

  // 有环 fallback：Kahn 算法无法处理的节点按 Y/X 阅读顺序补到已有层之后。
  // 注意 level 对全部节点初始化过，因此不能再使用 !level.has(id) 判断。
  if (processed.size < nodes.length) {
    const remaining = nodes
      .filter((n) => !processed.has(n.id))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const maxProcessedLevel = processed.size > 0
      ? Math.max(...Array.from(processed).map((id) => level.get(id) || 0))
      : -1;
    const layerCount = Math.min(3, Math.max(1, Math.ceil(remaining.length / 2)));
    const perLayer = Math.max(1, Math.ceil(remaining.length / layerCount));
    remaining.forEach((n, idx) => {
      level.set(n.id, maxProcessedLevel + 1 + Math.floor(idx / perLayer));
    });
  }

  const groups = new Map<number, NodeElement[]>();
  for (const n of nodes) {
    const lv = level.get(n.id) || 0;
    if (!groups.has(lv)) groups.set(lv, []);
    groups.get(lv)!.push(n);
  }

  return Array.from(groups.keys())
    .sort((a, b) => a - b)
    .map((lv) => groups.get(lv)!.sort((a, b) => a.x - b.x));
}

/**
 * 大范围删除或全画布重排拦截器：保护用户不被 Agent 误删或误乱改
 */
export function checkNeedsHumanConfirmation(
  elements: CanvasElement[],
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  userPrompt: string,
  assistantDraftReply: string,
  contextMode: 'full' | 'summary_clipped',
  contextStats: string
): PendingConfirmation | null {
  const totalNodes = elements.filter(isNodeElement).length;
  const affectedSet = new Set<string>();
  const reasons: string[] = [];
  const elementMap = new Map(elements.map((element) => [element.id, element]));
  const requestedDeleteIds = new Set<string>();
  const requestedLayoutIds = new Set<string>();
  let layoutAllNodes = false;

  // 先汇总整批调用，避免模型把一次大删除拆成多个单条 delete 来绕过阈值。
  for (const call of toolCalls) {
    const args = toPlainRecord(call.args);
    if (!args) continue;

    if (call.name === 'delete_elements' && Array.isArray(args.ids)) {
      for (const rawId of args.ids) {
        if (typeof rawId !== 'string') continue;
        const id = rawId.trim();
        if (elementMap.has(id)) requestedDeleteIds.add(id);
      }
    }
    if (call.name === 'layout_elements') {
      if (Array.isArray(args.targetIds) && args.targetIds.length > 0) {
        for (const rawId of args.targetIds) {
          if (typeof rawId !== 'string') continue;
          const id = rawId.trim();
          // 不要求目标节点已存在：同一轮前面的 create_elements 可能刚创建它们。
          if (id) requestedLayoutIds.add(id);
        }
      } else {
        layoutAllNodes = true;
      }
    }
  }

  // 删除节点会级联清理连线，确认阈值应使用实际受影响元素数。
  const affectedDeleteIds = new Set(requestedDeleteIds);
  for (const element of elements) {
    if (
      isEdgeElement(element) &&
      (affectedDeleteIds.has(element.fromId) || affectedDeleteIds.has(element.toId))
    ) {
      affectedDeleteIds.add(element.id);
    }
  }
  if (affectedDeleteIds.size > 0) {
    if (
      affectedDeleteIds.size >= 3 ||
      (totalNodes > 0 && affectedDeleteIds.size >= 2 && affectedDeleteIds.size / totalNodes >= 0.3)
    ) {
      affectedDeleteIds.forEach((id) => affectedSet.add(id));
      reasons.push(`批量删除 ${affectedDeleteIds.size} 个元素（含级联连线）`);
    }
  }

  const layoutCount = layoutAllNodes ? totalNodes : requestedLayoutIds.size;
  if (layoutCount >= 4) {
    if (layoutAllNodes) {
      elements.filter(isNodeElement).forEach((node) => affectedSet.add(node.id));
    } else {
      requestedLayoutIds.forEach((id) => affectedSet.add(id));
    }
    reasons.push(`大范围重排 ${layoutCount} 个节点布局（layers/grid/row）`);
  }

  if (reasons.length === 0) return null;

  return {
    id: generateId('confirm'),
    title: '检测到较大范围画布改写，请确认',
    description: `Agent 即将执行：${reasons.join('；')}。为防止误删或打乱原有排版，请确认是否继续。`,
    affectedIds: Array.from(affectedSet),
    toolCalls,
    assistantDraftReply,
    contextMode,
    contextStats,
    userPrompt,
  };
}

export function createExecutionLog(params: {
  provider: string;
  model: string;
  userPrompt: string;
  assistantReply: string;
  contextMode: 'full' | 'summary_clipped';
  contextStats: string;
  toolRecords: ToolExecutionRecord[];
  diff?: ElementDiff;
  beforeSnapshot?: CanvasElement[];
}): AgentExecutionLog {
  return {
    id: generateId('log'),
    timestamp: Date.now(),
    ...params,
  };
}
