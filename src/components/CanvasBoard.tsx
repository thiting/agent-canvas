import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Crosshair,
  MousePointer,
  PlusSquare,
  StickyNote,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CanvasElement, EdgeElement, NodeElement, ShapeVariant } from '../types/canvas';
import { defaultStyleForType, generateId, isEdgeElement, isNodeElement } from '../engine/canvasStore';

type InteractionMode = 'select' | 'connect';

interface CanvasBoardProps {
  elements: CanvasElement[];
  selectedIds: string[];
  highlightedIds: string[];
  isReadOnly?: boolean;
  onChangeElements: (next: CanvasElement[]) => void;
  onChangeSelectedIds: (nextIds: string[]) => void;
}

const COLOR_PRESETS = [
  { name: '晴空蓝', fill: '#e0f2fe', stroke: '#0284c7', textColor: '#0c4a6e' },
  { name: '便利黄', fill: '#fef08a', stroke: '#eab308', textColor: '#422006' },
  { name: '薄荷绿', fill: '#dcfce7', stroke: '#16a34a', textColor: '#14532d' },
  { name: '香芋紫', fill: '#ede9fe', stroke: '#7c3aed', textColor: '#4c1d95' },
  { name: '警示红', fill: '#fee2e2', stroke: '#dc2626', textColor: '#7f1d1d' },
  { name: '纯净白', fill: '#ffffff', stroke: '#94a3b8', textColor: '#0f172a' },
];

export const CanvasBoard: React.FC<CanvasBoardProps> = ({
  elements,
  selectedIds,
  highlightedIds,
  isReadOnly = false,
  onChangeElements,
  onChangeSelectedIds,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<InteractionMode>('select');
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  // 视口平移与缩放
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);

  // 拖拽 / 缩放 / 框选 / 平移状态
  const [dragState, setDragState] = useState<
    | { kind: 'move'; startMouseX: number; startMouseY: number; initialPositions: Record<string, { x: number; y: number }> }
    | { kind: 'resize'; id: string; startMouseX: number; startMouseY: number; initW: number; initH: number }
    | { kind: 'pan'; startMouseX: number; startMouseY: number; initPanX: number; initPanY: number }
    | { kind: 'marquee'; startX: number; startY: number; currX: number; currY: number }
    | null
  >(null);

  const nodes = elements.filter(isNodeElement);
  const edges = elements.filter(isEdgeElement);
  const selectedSet = new Set(selectedIds);
  const highlightedSet = new Set(highlightedIds);

  // 将屏幕鼠标坐标转成画布逻辑坐标
  const clientToCanvas = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const deleteSelected = () => {
    if (selectedIds.length === 0) return;
    const delSet = new Set(selectedIds);
    const next = elements.filter((el) => {
      if (delSet.has(el.id)) return false;
      if (isEdgeElement(el) && (delSet.has(el.fromId) || delSet.has(el.toId))) return false;
      return true;
    });
    onChangeElements(next);
    onChangeSelectedIds([]);
  };

  // 键盘 Delete 删除选中元素
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isReadOnly || editingId) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0) {
        e.preventDefault();
        deleteSelected();
      }
      if (e.key === 'Escape') {
        setConnectSourceId(null);
        setMode('select');
        onChangeSelectedIds([]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // 全局鼠标移动与松开处理
  useEffect(() => {
    if (!dragState) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (dragState.kind === 'pan') {
        setPan({
          x: dragState.initPanX + (e.clientX - dragState.startMouseX),
          y: dragState.initPanY + (e.clientY - dragState.startMouseY),
        });
        return;
      }

      if (dragState.kind === 'move') {
        const dx = (e.clientX - dragState.startMouseX) / zoom;
        const dy = (e.clientY - dragState.startMouseY) / zoom;
        const next = elements.map((el) => {
          if (!isNodeElement(el) || !dragState.initialPositions[el.id]) return el;
          const init = dragState.initialPositions[el.id];
          return {
            ...el,
            x: Math.max(0, Math.min(4000, Math.round(init.x + dx))),
            y: Math.max(0, Math.min(4000, Math.round(init.y + dy))),
            updatedAt: Date.now(),
          };
        });
        onChangeElements(next);
        return;
      }

      if (dragState.kind === 'resize') {
        const dx = (e.clientX - dragState.startMouseX) / zoom;
        const dy = (e.clientY - dragState.startMouseY) / zoom;
        const next = elements.map((el) => {
          if (el.id !== dragState.id || !isNodeElement(el)) return el;
          return {
            ...el,
            width: Math.max(60, Math.min(1000, Math.round(dragState.initW + dx))),
            height: Math.max(36, Math.min(800, Math.round(dragState.initH + dy))),
            updatedAt: Date.now(),
          };
        });
        onChangeElements(next);
        return;
      }

      if (dragState.kind === 'marquee') {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          setDragState({
            ...dragState,
            currX: (e.clientX - rect.left - pan.x) / zoom,
            currY: (e.clientY - rect.top - pan.y) / zoom,
          });
        }
      }
    };

    const handleMouseUp = () => {
      if (dragState.kind === 'marquee') {
        const minX = Math.min(dragState.startX, dragState.currX);
        const maxX = Math.max(dragState.startX, dragState.currX);
        const minY = Math.min(dragState.startY, dragState.currY);
        const maxY = Math.max(dragState.startY, dragState.currY);
        if (maxX - minX > 8 || maxY - minY > 8) {
          const hitIds = nodes
            .filter(
              (n) =>
                n.x + n.width >= minX &&
                n.x <= maxX &&
                n.y + n.height >= minY &&
                n.y <= maxY
            )
            .map((n) => n.id);
          onChangeSelectedIds(hitIds);
        }
      }
      setDragState(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [dragState, elements, nodes, zoom, pan.x, pan.y, onChangeElements, onChangeSelectedIds]);

  const addNode = (type: 'shape' | 'sticky' | 'text') => {
    const rect = containerRef.current?.getBoundingClientRect();
    const centerX = rect ? (rect.width / 2 - pan.x) / zoom : 320;
    const centerY = rect ? (rect.height / 2 - pan.y) / zoom : 220;
    const defaults = defaultStyleForType(type);
    const offset = (nodes.length % 5) * 24;
    const id = generateId(type, elements.map((el) => el.id));
    const labelMap = {
      shape: '新图形节点',
      sticky: '双击编辑便签',
      text: '新文本标签',
    };
    const now = Date.now();
    const newNode: NodeElement = {
      id,
      type,
      x: Math.max(20, Math.round(centerX - defaults.width / 2 + offset)),
      y: Math.max(20, Math.round(centerY - defaults.height / 2 + offset)),
      width: defaults.width,
      height: defaults.height,
      text: labelMap[type],
      fill: defaults.fill,
      stroke: defaults.stroke,
      textColor: defaults.textColor,
      fontSize: defaults.fontSize,
      shapeVariant: defaults.shapeVariant,
      createdAt: now,
      updatedAt: now,
    };
    onChangeElements([...elements, newNode]);
    onChangeSelectedIds([id]);
    setMode('select');
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).dataset.canvasBg) return;
    if (editingId) commitEditing();

    if (e.button === 1 || e.altKey) {
      e.preventDefault();
      setDragState({
        kind: 'pan',
        startMouseX: e.clientX,
        startMouseY: e.clientY,
        initPanX: pan.x,
        initPanY: pan.y,
      });
      return;
    }

    if (mode === 'connect') {
      setConnectSourceId(null);
      return;
    }

    const pt = clientToCanvas(e.clientX, e.clientY);
    onChangeSelectedIds([]);
    setDragState({
      kind: 'marquee',
      startX: pt.x,
      startY: pt.y,
      currX: pt.x,
      currY: pt.y,
    });
  };

  const handleNodeMouseDown = (e: React.MouseEvent, node: NodeElement) => {
    e.stopPropagation();
    if (editingId && editingId !== node.id) commitEditing();
    if (editingId === node.id) return;

    if (mode === 'connect') {
      if (!connectSourceId) {
        setConnectSourceId(node.id);
      } else if (connectSourceId === node.id) {
        setConnectSourceId(null);
      } else {
        const exists = edges.some((ed) => ed.fromId === connectSourceId && ed.toId === node.id);
        if (!exists) {
          const now = Date.now();
          const newEdge: EdgeElement = {
            id: generateId('edge', elements.map((el) => el.id)),
            type: 'edge',
            fromId: connectSourceId,
            toId: node.id,
            stroke: '#64748b',
            createdAt: now,
            updatedAt: now,
          };
          onChangeElements([...elements, newEdge]);
          onChangeSelectedIds([newEdge.id]);
        }
        setConnectSourceId(null);
        setMode('select');
      }
      return;
    }

    let nextSelected = selectedIds;
    if (e.shiftKey) {
      nextSelected = selectedSet.has(node.id)
        ? selectedIds.filter((id) => id !== node.id)
        : [...selectedIds, node.id];
      onChangeSelectedIds(nextSelected);
    } else if (!selectedSet.has(node.id)) {
      nextSelected = [node.id];
      onChangeSelectedIds(nextSelected);
    }

    const activeIds = nextSelected.includes(node.id) ? nextSelected : [node.id];
    const initialPositions: Record<string, { x: number; y: number }> = {};
    nodes.forEach((n) => {
      if (activeIds.includes(n.id)) {
        initialPositions[n.id] = { x: n.x, y: n.y };
      }
    });

    setDragState({
      kind: 'move',
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      initialPositions,
    });
  };

  const startEditing = (el: CanvasElement) => {
    setEditingId(el.id);
    setEditingText(isNodeElement(el) ? el.text : el.label || '');
  };

  const commitEditing = () => {
    if (!editingId) return;
    const trimmed = editingText.trim();
    const target = elements.find((e) => e.id === editingId);
    if (target) {
      if (isNodeElement(target) && trimmed) {
        onChangeElements(
          elements.map((e) => (e.id === editingId ? { ...e, text: trimmed, updatedAt: Date.now() } : e))
        );
      } else if (isEdgeElement(target)) {
        onChangeElements(
          elements.map((e) => (e.id === editingId ? { ...e, label: trimmed, updatedAt: Date.now() } : e))
        );
      }
    }
    setEditingId(null);
    setEditingText('');
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.min(2, Math.max(0.4, Number((z + delta).toFixed(2)))));
    } else {
      setPan((p) => ({
        x: p.x - e.deltaX * 0.6,
        y: p.y - e.deltaY * 0.6,
      }));
    }
  };

  const selectedNodes = nodes.filter((n) => selectedSet.has(n.id));
  const selectedEdges = edges.filter((e) => selectedSet.has(e.id));

  const applyColorPreset = (preset: (typeof COLOR_PRESETS)[number]) => {
    onChangeElements(
      elements.map((el) => {
        if (!selectedSet.has(el.id) || !isNodeElement(el)) return el;
        return {
          ...el,
          fill: el.type === 'text' ? 'transparent' : preset.fill,
          stroke: el.type === 'text' ? 'transparent' : preset.stroke,
          textColor: preset.textColor,
          updatedAt: Date.now(),
        };
      })
    );
  };

  const changeShapeVariant = (variant: ShapeVariant) => {
    onChangeElements(
      elements.map((el) =>
        selectedSet.has(el.id) && el.type === 'shape' ? { ...el, shapeVariant: variant, updatedAt: Date.now() } : el
      )
    );
  };

  const adjustFontSize = (delta: number) => {
    onChangeElements(
      elements.map((el) => {
        if (!selectedSet.has(el.id) || !isNodeElement(el)) return el;
        return {
          ...el,
          fontSize: Math.min(32, Math.max(12, el.fontSize + delta)),
          updatedAt: Date.now(),
        };
      })
    );
  };

  return (
    <div className="relative flex-1 h-full overflow-hidden bg-slate-50 select-none">
      {/* 顶部悬浮创作工具栏 */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 bg-white/95 backdrop-blur border border-slate-200 shadow-lg rounded-xl px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => {
            setMode('select');
            setConnectSourceId(null);
          }}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${
            mode === 'select' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
          title="选择与拖拽（支持空白处框选、Shift多选、Alt+左键或滚轮平移）"
        >
          <MousePointer className="w-3.5 h-3.5" />
          选择
        </button>

        <div className="w-px h-5 bg-slate-200 mx-0.5" />

        <button
          type="button"
          onClick={() => addNode('shape')}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-sky-50 hover:text-sky-700 transition"
        >
          <PlusSquare className="w-3.5 h-3.5 text-sky-600" />
          图形
        </button>
        <button
          type="button"
          onClick={() => addNode('sticky')}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-amber-50 hover:text-amber-700 transition"
        >
          <StickyNote className="w-3.5 h-3.5 text-amber-500" />
          便签
        </button>
        <button
          type="button"
          onClick={() => addNode('text')}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-100 transition"
        >
          <Type className="w-3.5 h-3.5 text-slate-600" />
          文本
        </button>

        <button
          type="button"
          onClick={() => {
            setMode(mode === 'connect' ? 'select' : 'connect');
            setConnectSourceId(null);
          }}
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${
            mode === 'connect'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'
          }`}
        >
          <ArrowRight className="w-3.5 h-3.5" />
          {mode === 'connect' ? (connectSourceId ? '请点终点' : '请点起点') : '连线'}
        </button>

        {selectedIds.length > 0 && (
          <>
            <div className="w-px h-5 bg-slate-200 mx-0.5" />
            <button
              type="button"
              onClick={deleteSelected}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-600 hover:bg-red-50 transition"
              title="删除选中 (Delete)"
            >
              <Trash2 className="w-3.5 h-3.5" />
              删除 ({selectedIds.length})
            </button>
          </>
        )}
      </div>

      {/* 选中属性悬浮条 */}
      {(selectedNodes.length > 0 || selectedEdges.length > 0) && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 bg-white/95 backdrop-blur border border-slate-200 shadow-md rounded-xl px-3 py-1.5 text-xs">
          {selectedNodes.length > 0 && (
            <>
              <div className="flex items-center gap-1">
                {COLOR_PRESETS.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    title={p.name}
                    onClick={() => applyColorPreset(p)}
                    className="w-4 h-4 rounded-full border border-slate-300 hover:scale-110 transition"
                    style={{ backgroundColor: p.fill === '#ffffff' ? '#f8fafc' : p.fill, borderColor: p.stroke }}
                  />
                ))}
              </div>
              {selectedNodes.some((n) => n.type === 'shape') && (
                <>
                  <div className="w-px h-4 bg-slate-200" />
                  <button
                    type="button"
                    onClick={() => changeShapeVariant('rect')}
                    className="px-1.5 py-0.5 rounded hover:bg-slate-100 text-slate-600"
                  >
                    矩形
                  </button>
                  <button
                    type="button"
                    onClick={() => changeShapeVariant('pill')}
                    className="px-1.5 py-0.5 rounded hover:bg-slate-100 text-slate-600"
                  >
                    胶囊
                  </button>
                  <button
                    type="button"
                    onClick={() => changeShapeVariant('diamond')}
                    className="px-1.5 py-0.5 rounded hover:bg-slate-100 text-slate-600"
                  >
                    菱形
                  </button>
                </>
              )}
              <div className="w-px h-4 bg-slate-200" />
              <button
                type="button"
                onClick={() => adjustFontSize(-2)}
                className="px-1.5 py-0.5 rounded hover:bg-slate-100 text-slate-700 font-medium"
              >
                A-
              </button>
              <button
                type="button"
                onClick={() => adjustFontSize(2)}
                className="px-1.5 py-0.5 rounded hover:bg-slate-100 text-slate-700 font-medium"
              >
                A+
              </button>
            </>
          )}
          {selectedEdges.length === 1 && selectedNodes.length === 0 && (
            <button
              type="button"
              onClick={() => startEditing(selectedEdges[0])}
              className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700"
            >
              编辑连线标签
            </button>
          )}
        </div>
      )}

      {/* 左下角操作提示 & 右下角缩放控制 */}
      <div className="absolute bottom-3 left-3 z-20 text-[11px] text-slate-500 bg-white/85 backdrop-blur px-2.5 py-1 rounded-lg border border-slate-200">
        双击元素编辑文字 · 拖拽空白框选 · Shift 多选 · 滚轮移动 / Ctrl+滚轮缩放
      </div>

      <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1 bg-white/90 backdrop-blur px-2 py-1 rounded-lg border border-slate-200 shadow-sm text-xs text-slate-600">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.1).toFixed(2))))}
          className="p-1 hover:bg-slate-100 rounded"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="w-11 text-center font-mono">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(2, Number((z + 0.1).toFixed(2))))}
          className="p-1 hover:bg-slate-100 rounded"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          className="p-1 hover:bg-slate-100 rounded"
          title="复位视角"
        >
          <Crosshair className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 主画布交互区域 */}
      <div
        ref={containerRef}
        data-canvas-bg="true"
        onMouseDown={handleCanvasMouseDown}
        onWheel={handleWheel}
        className={`w-full h-full relative ${mode === 'connect' ? 'cursor-crosshair' : 'cursor-default'}`}
        style={{
          backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
          backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        <div
          data-canvas-bg="true"
          className="absolute inset-0 origin-top-left pointer-events-none"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
        >
          {/* SVG 连线层 */}
          <svg
            className="overflow-visible absolute top-0 left-0 w-full h-full pointer-events-none"
            width="4200"
            height="4200"
          >
            <defs>
              <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                <polygon points="0 0, 10 3.5, 0 7" fill="#64748b" />
              </marker>
              <marker id="arrowhead-selected" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                <polygon points="0 0, 10 3.5, 0 7" fill="#2563eb" />
              </marker>
            </defs>

            {edges.map((edge) => {
              const fromNode = nodes.find((n) => n.id === edge.fromId);
              const toNode = nodes.find((n) => n.id === edge.toId);
              if (!fromNode || !toNode) return null;

              const { x1, y1, x2, y2 } = computeEdgeEndpoints(fromNode, toNode);
              const isSelected = selectedSet.has(edge.id);
              const isHighlighted = highlightedSet.has(edge.id);
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;

              return (
                <g key={edge.id} className="pointer-events-auto cursor-pointer">
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="transparent"
                    strokeWidth={14}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChangeSelectedIds([edge.id]);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startEditing(edge);
                    }}
                  />
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={isSelected || isHighlighted ? '#2563eb' : edge.stroke || '#64748b'}
                    strokeWidth={isSelected || isHighlighted ? 2.5 : 1.8}
                    markerEnd={isSelected || isHighlighted ? 'url(#arrowhead-selected)' : 'url(#arrowhead)'}
                    className="transition-colors"
                  />
                  {(edge.label || editingId === edge.id) && (
                    <g transform={`translate(${midX}, ${midY})`}>
                      {editingId === edge.id ? (
                        <foreignObject x={-60} y={-14} width={120} height={28}>
                          <input
                            autoFocus
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            onBlur={commitEditing}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitEditing();
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="w-full h-full text-center text-xs bg-white border border-blue-500 rounded px-1 outline-none"
                          />
                        </foreignObject>
                      ) : (
                        <g
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeSelectedIds([edge.id]);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            startEditing(edge);
                          }}
                        >
                          <rect
                            x={-Math.max(24, edge.label!.length * 6.5)}
                            y={-11}
                            width={Math.max(48, edge.label!.length * 13)}
                            height={22}
                            rx={6}
                            fill="#ffffff"
                            stroke={isSelected ? '#2563eb' : '#cbd5e1'}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fontSize={11}
                            fill="#334155"
                          >
                            {edge.label}
                          </text>
                        </g>
                      )}
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* DOM 节点渲染层 */}
          {nodes.map((node) => {
            const isSelected = selectedSet.has(node.id);
            const isHighlighted = highlightedSet.has(node.id);
            const isConnectSource = connectSourceId === node.id;
            const isEditing = editingId === node.id;
            const isDiamond=node.type==='shape'&&node.shapeVariant==='diamond'
            const borderRadius =
              node.type === 'shape' && node.shapeVariant === 'pill'
                ? '9999px'
                : node.type === 'sticky'
                  ? '4px'
                  : '10px';

            return (
              <div
                key={node.id}
                onMouseDown={(e) => handleNodeMouseDown(e, node)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  startEditing(node);
                }}
                className={`pointer-events-auto absolute group flex items-center justify-center p-2.5 text-center transition-shadow ${
                  node.type === 'sticky' ? 'shadow-md' : !isDiamond &&node.type === 'shape' ? 'shadow-sm' : ''
                } ${isHighlighted ? 'ring-4 ring-blue-400/70 animate-pulse' : ''} ${
                  isSelected ? 'ring-2 ring-blue-600 shadow-lg' : ''
                } ${isConnectSource ? 'ring-2 ring-indigo-500 ring-offset-2' : ''}`}
                style={{
                  left: node.x,
                  top: node.y,
                  width: node.width,
                  height: node.height,
                  backgroundColor: isDiamond?'transparent':node.fill,
                  border:isDiamond?'none': node.type === 'text' && !isSelected ? '1px dashed transparent' : `1.5px solid ${node.stroke}`,
                  borderRadius,
                  color: node.textColor,
                  fontSize: node.fontSize,
                }}
              >
                {/* 节点 ID 徽标（悬浮或选中/高亮时清晰显示） */}
                <span
                  className={`absolute -top-5 left-0 text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-white transition-opacity pointer-events-none ${
                    isSelected || isHighlighted ? 'opacity-90' : 'opacity-0 group-hover:opacity-75'
                  }`}
                >
                  {node.id}
                </span>
                {/* 菱形节点专用：用 SVG 多边形画一个撑满盒子的菱形底图 */}
                {isDiamond && (
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none" // 允许随节点宽高拉伸，不变形
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    <polygon
                      points="50,2 98,50 50,98 2,50" // 上、右、下、左四个顶点坐标
                      fill={node.fill}
                      stroke={node.stroke}
                      strokeWidth={2.5}
                      vectorEffect="non-scaling-stroke" // 拉伸时边框保持均匀细线
                    />
                  </svg>
                )}
                {isEditing ? (
                  <textarea
                    autoFocus
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                    onBlur={commitEditing}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitEditing();
                      }
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                    className="w-full h-full resize-none bg-white/90 text-slate-900 rounded p-1 text-center outline-none border border-blue-400"
                    style={{ fontSize: node.fontSize }}
                  />
                ) : (
                  <div className="relative z-10 w-full break-words whitespace-pre-wrap leading-snug pointer-events-none">
                    {node.text}
                  </div>
                )}

                {/* 右下角缩放手柄 */}
                {isSelected && !isEditing && (
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setDragState({
                        kind: 'resize',
                        id: node.id,
                        startMouseX: e.clientX,
                        startMouseY: e.clientY,
                        initW: node.width,
                        initH: node.height,
                      });
                    }}
                    className="absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 bg-white border-2 border-blue-600 rounded-sm cursor-nwse-resize shadow"
                  />
                )}
              </div>
            );
          })}

          {/* 框选矩形 */}
          {dragState?.kind === 'marquee' && (
            <div
              className="absolute border border-blue-500 bg-blue-500/10 pointer-events-none"
              style={{
                left: Math.min(dragState.startX, dragState.currX),
                top: Math.min(dragState.startY, dragState.currY),
                width: Math.abs(dragState.currX - dragState.startX),
                height: Math.abs(dragState.currY - dragState.startY),
              }}
            />
          )}
        </div>
      </div>

      {isReadOnly && (
        <div className="absolute inset-0 z-40 flex cursor-wait items-start justify-center bg-slate-900/5 backdrop-blur-[1px]">
          <div className="mt-20 rounded-lg bg-slate-900/85 px-3 py-1.5 text-xs text-white shadow-lg">
            Agent 正在改写画布，编辑已暂时锁定…
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * 计算连接两个节点外接矩形边缘的精准起止点坐标
 */
function computeEdgeEndpoints(from: NodeElement, to: NodeElement) {
  const cx1 = from.x + from.width / 2;
  const cy1 = from.y + from.height / 2;
  const cx2 = to.x + to.width / 2;
  const cy2 = to.y + to.height / 2;

  const dx = cx2 - cx1;
  const dy = cy2 - cy1;

  if (dx === 0 && dy === 0) {
    return { x1: cx1, y1: cy1, x2: cx2, y2: cy2 };
  }

  const p1 = rectEdgeIntersection(cx1, cy1, from.width / 2, from.height / 2, dx, dy);
  const p2 = rectEdgeIntersection(cx2, cy2, to.width / 2, to.height / 2, -dx, -dy);

  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

function rectEdgeIntersection(cx: number, cy: number, hw: number, hh: number, dx: number, dy: number) {
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const scale =
    absDx * hh > absDy * hw
      ? hw / (absDx || 1)
      : hh / (absDy || 1);
  return {
    x: cx + dx * scale,
    y: cy + dy * scale,
  };
}
