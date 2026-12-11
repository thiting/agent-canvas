import type { CanvasElement, EdgeElement, NodeElement } from '../types/canvas';
import { isEdgeElement, isNodeElement } from './canvasStore';

export interface CanvasContextPacket {
  mode: 'full' | 'summary_clipped';
  statsLabel: string;
  includedIds: string[];
  promptContextText: string;
}

const CLIP_THRESHOLD = 12;
const MAX_CLIPPED_TEXT_LENGTH = 240;

/**
 * 画布感知与大画布上下文裁剪器：
 * - 元素总数 <= 12：发送完整结构化画布状态；
 * - 元素总数 > 12：生成全局统计摘要 + 仅携带「当前选中 + 连线/空间邻近节点 + 用户提问关键词检索匹配节点」。
 */
export function buildCanvasContext(
  elements: CanvasElement[],
  selectedIds: string[],
  userPrompt: string
): CanvasContextPacket {
  const nodes = elements.filter(isNodeElement);
  const edges = elements.filter(isEdgeElement);
  const existingIds = new Set(elements.map((e) => e.id));
  const activeSelectedIds = selectedIds.filter((id) => existingIds.has(id));
  const selectedSet = new Set(activeSelectedIds);

  if (elements.length <= CLIP_THRESHOLD) {
    const payload = {
      mode: 'full',
      totalElements: elements.length,
      selectedIds: activeSelectedIds,
      nodes: nodes.map((n) => serializeNode(n)),
      edges: edges.map(serializeEdge),
    };
    return {
      mode: 'full',
      statsLabel: `全量感知（${nodes.length} 节点 / ${edges.length} 连线）`,
      includedIds: elements.map((e) => e.id),
      promptContextText: JSON.stringify(payload, null, 2),
    };
  }

  // 大画布：摘要 + 选中 + 邻近 + 关键词相关性检索
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const includedNodeIds = new Set<string>();

  // 1. 加入当前选中节点（已过滤掉本地存储中遗留的 stale ID）
  for (const id of activeSelectedIds) {
    if (nodeMap.has(id)) includedNodeIds.add(id);
  }

  // 2. 加入与选中节点直接相连的节点；若选中的是连线，则把两端节点一起带入
  for (const edge of edges) {
    if (selectedSet.has(edge.id)) {
      if (nodeMap.has(edge.fromId)) includedNodeIds.add(edge.fromId);
      if (nodeMap.has(edge.toId)) includedNodeIds.add(edge.toId);
      continue;
    }
    if (selectedSet.has(edge.fromId) && nodeMap.has(edge.toId)) {
      includedNodeIds.add(edge.toId);
    }
    if (selectedSet.has(edge.toId) && nodeMap.has(edge.fromId)) {
      includedNodeIds.add(edge.fromId);
    }
  }

  // 3. 加入空间距离最近的邻近节点（最多补 4 个）
  if (includedNodeIds.size > 0) {
    const anchorNodes = Array.from(includedNodeIds)
      .map((id) => nodeMap.get(id)!)
      .filter(Boolean);
    const avgX = anchorNodes.reduce((s, n) => s + n.x + n.width / 2, 0) / anchorNodes.length;
    const avgY = anchorNodes.reduce((s, n) => s + n.y + n.height / 2, 0) / anchorNodes.length;

    const nearest = nodes
      .filter((n) => !includedNodeIds.has(n.id))
      .map((n) => ({
        id: n.id,
        dist: Math.hypot(n.x + n.width / 2 - avgX, n.y + n.height / 2 - avgY),
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 4);

    nearest.forEach((item) => includedNodeIds.add(item.id));
  }

  // 4. 关键词相关性检索（按用户输入提取词片段，匹配节点文本）
  const keywordMatches = findKeywordRelevantNodes(nodes, userPrompt)
    .filter((n) => !includedNodeIds.has(n.id))
    .slice(0, 5);
  keywordMatches.forEach((n) => includedNodeIds.add(n.id));

  // 5. 若仍无选中且无关键词命中，取画布上按阅读顺序（左上->右下）前 6 个代表性节点
  if (includedNodeIds.size === 0) {
    [...nodes]
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .slice(0, 6)
      .forEach((n) => includedNodeIds.add(n.id));
  }

  const includedNodes = nodes.filter((n) => includedNodeIds.has(n.id));
  const includedNodeIdSet = new Set(includedNodes.map((n) => n.id));
  // 只发送两端都在上下文里的连线，避免模型看到指向“不存在节点”的 fromId/toId。
  const includedEdges = edges.filter(
    (e) => includedNodeIdSet.has(e.fromId) && includedNodeIdSet.has(e.toId)
  );

  const typeCounts = {
    shape: nodes.filter((n) => n.type === 'shape').length,
    sticky: nodes.filter((n) => n.type === 'sticky').length,
    text: nodes.filter((n) => n.type === 'text').length,
    edge: edges.length,
  };

  const sampleKeywords = nodes
    .filter((n) => !includedNodeIds.has(n.id))
    .slice(0, 8)
    .map((n) => `${n.id}(${n.text.slice(0, 12)})`);

  const payload = {
    mode: 'summary_clipped',
    notice: '画布元素较多，已启用智能摘要裁剪，仅传输选中节点、邻近节点及关键词匹配节点。',
    globalSummary: {
      totalElements: elements.length,
      counts: typeCounts,
      omittedNodesPreview: sampleKeywords,
    },
    selectedIds: activeSelectedIds,
    focusedNodes: includedNodes.map((n) => serializeNode(n, MAX_CLIPPED_TEXT_LENGTH)),
    relatedEdges: includedEdges.map(serializeEdge),
  };

  const includedIds = [...includedNodes.map((n) => n.id), ...includedEdges.map((e) => e.id)];

  return {
    mode: 'summary_clipped',
    statsLabel: `大图摘要裁剪（仅传 ${includedNodes.length}/${nodes.length} 节点 + ${includedEdges.length}/${edges.length} 连线）`,
    includedIds,
    promptContextText: JSON.stringify(payload, null, 2),
  };
}

function serializeNode(n: NodeElement, maxTextLength?: number) {
  const text =
    maxTextLength && n.text.length > maxTextLength
      ? `${n.text.slice(0, maxTextLength)}…`
      : n.text;
  return {
    id: n.id,
    type: n.type,
    x: n.x,
    y: n.y,
    width: n.width,
    height: n.height,
    text,
    fill: n.fill,
  };
}

function serializeEdge(e: EdgeElement) {
  return {
    id: e.id,
    type: e.type,
    fromId: e.fromId,
    toId: e.toId,
    label: e.label || '',
  };
}

function findKeywordRelevantNodes(nodes: NodeElement[], query: string): NodeElement[] {
  const cleaned = query
    .toLowerCase()
    .replace(/[，。！？、,.!?\s]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const tokens = new Set<string>();
  cleaned.split(' ').forEach((word) => {
    if (word.length >= 2) tokens.add(word);
    // 中文二元组切片，提升匹配率
    if (/[\u4e00-\u9fa5]/.test(word) && word.length >= 2) {
      for (let i = 0; i < word.length - 1; i++) {
        tokens.add(word.slice(i, i + 2));
      }
    }
  });

  return nodes
    .map((node) => {
      const lowerText = node.text.toLowerCase();
      let score = 0;
      tokens.forEach((tk) => {
        if (lowerText.includes(tk)) score += tk.length;
      });
      return { node, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.node);
}
