import { useEffect, useMemo, useState } from 'react';
import { Download, Eraser, Layers, Network, Sparkles } from 'lucide-react';
import { CanvasBoard } from './components/CanvasBoard';
import { ChatPanel } from './components/ChatPanel';
import { buildCanvasContext } from './engine/canvasContext';
import {
  createExecutionLog,
  executeToolCallsBatch,
  generateId,
  STORAGE_KEYS,
} from './engine/canvasStore';
import {
  normalizeConfig,
  normalizeElements,
  normalizeLogs,
  normalizeMessages,
  normalizeSelectedIds,
  readJson,
  safeSetJson,
} from './engine/persistence';
import { createLargeCanvasSample, createMessyFlowSample } from './engine/sampleData';
import { getRuntime } from './runtime/agentRuntime';
import type {
  AgentConfig,
  AgentExecutionLog,
  CanvasElement,
  ChatMessage,
  PendingConfirmation,
} from './types/canvas';

const DEFAULT_CONFIG: AgentConfig = {
  provider: 'deepseek',
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
};

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'msg_welcome',
    role: 'assistant',
    timestamp: Date.now(),
    content:
      '你好！我是集成在画布里的 Agent 助手。\n' +
      '• 右上角「齿轮」可填入 DeepSeek API Key（或切到本地 Mock 模式离线演示）；\n' +
      '• 顶部可一键加载「杂乱流程样例」或「18节点大图样例」；\n' +
      '• 你也可以直接框选节点问我“这组在干什么 / 整理成三层”，或让我“从空白生成一张结构图”。',
  },
];

export function App() {
  const [elements, setElements] = useState<CanvasElement[]>(() => {
    const stored = readJson(STORAGE_KEYS.ELEMENTS);
    return stored === undefined ? createMessyFlowSample() : normalizeElements(stored);
  });
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    normalizeSelectedIds(readJson(STORAGE_KEYS.SELECTED), elements)
  );
  const [logs, setLogs] = useState<AgentExecutionLog[]>(() => {
    const stored = readJson(STORAGE_KEYS.LOGS);
    return stored === undefined ? [] : normalizeLogs(stored);
  });
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const stored = readJson(STORAGE_KEYS.MESSAGES);
    return stored === undefined ? INITIAL_MESSAGES : normalizeMessages(stored);
  });
  const [config, setConfig] = useState<AgentConfig>(() => {
    const stored = readJson(STORAGE_KEYS.CONFIG);
    return stored === undefined ? DEFAULT_CONFIG : normalizeConfig(stored, DEFAULT_CONFIG);
  });

  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // 本地持久化同步：刷新后画布与 Agent 执行记录不丢失
  useEffect(() => {
    safeSetJson(STORAGE_KEYS.ELEMENTS, elements);
  }, [elements]);

  useEffect(() => {
    safeSetJson(STORAGE_KEYS.SELECTED, selectedIds);
  }, [selectedIds]);

  useEffect(() => {
    safeSetJson(STORAGE_KEYS.LOGS, logs);
  }, [logs]);

  useEffect(() => {
    safeSetJson(STORAGE_KEYS.MESSAGES, messages);
  }, [messages]);

  useEffect(() => {
    safeSetJson(STORAGE_KEYS.CONFIG, config);
  }, [config]);

  const contextPreview = useMemo(
    () => buildCanvasContext(elements, selectedIds, ''),
    [elements, selectedIds]
  );

  const flashHighlight = (ids: string[]) => {
    if (ids.length === 0) return;
    setHighlightedIds(ids);
    setTimeout(() => {
      setHighlightedIds((prev) => (prev === ids ? [] : prev));
    }, 2200);
  };

  // 查找最近一条尚未撤销、且包含改写快照的 Agent 日志
  const latestUndoableLogIndex = useMemo(() => {
    for (let i = logs.length - 1; i >= 0; i--) {
      if (!logs[i].undone && logs[i].beforeSnapshot) {
        return i;
      }
    }
    return -1;
  }, [logs]);

  const handleUndoLastAgent = () => {
    if (latestUndoableLogIndex === -1) return;
    const targetLog = logs[latestUndoableLogIndex];
    if (!targetLog.beforeSnapshot) return;

    // 撤销时同时取消尚未确认的改写，避免旧确认卡片继续执行。
    setPendingConfirmation(null);
    setElements(targetLog.beforeSnapshot);
    setSelectedIds([]);
    setLogs((prev) =>
      prev.map((item, idx) => (idx === latestUndoableLogIndex ? { ...item, undone: true } : item))
    );
    setMessages((prev) => [
      ...prev,
      {
        id: generateId('msg'),
        role: 'assistant',
        timestamp: Date.now(),
        content: `已撤销最近一次 Agent 改写（原改动：${targetLog.diff?.summary || '画布修改'}），画布已恢复至修改前快照。`,
      },
    ]);
  };

  const handleSendMessage = async (userPrompt: string) => {
    const userMsg: ChatMessage = {
      id: generateId('msg'),
      role: 'user',
      content: userPrompt,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setPendingConfirmation(null);
    setIsBusy(true);

    const beforeSnapshot = elements.map((e) => ({ ...e }));

    try {
      const runtime = getRuntime(config);
      const historyForModel = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

      const response = await runtime.runTurn({
        userPrompt,
        elements,
        selectedIds,
        historyMessages: historyForModel,
        config,
      });

      if (response.pendingConfirmation) {
        setPendingConfirmation(response.pendingConfirmation);
        setMessages((prev) => [
          ...prev,
          {
            id: generateId('msg'),
            role: 'assistant',
            content: response.reply,
            timestamp: Date.now(),
            referencedIds: response.referencedIds,
            toolRecords: response.toolRecords,
          },
        ]);
        flashHighlight(response.pendingConfirmation.affectedIds);
        return;
      }

      const changed = response.nextElements !== elements;
      if (changed) {
        setElements(response.nextElements);
      }

      const addedOrUpdated = response.toolRecords
        .filter((r) => r.status === 'success')
        .flatMap((r) => r.affectedIds);
      const highlightTarget = addedOrUpdated.length > 0 ? addedOrUpdated : response.referencedIds;
      flashHighlight(highlightTarget);

      const newIds = new Set(response.nextElements.map((e) => e.id));
      const prevIds = new Set(beforeSnapshot.map((e) => e.id));
      const addedIds = [...newIds].filter((id) => !prevIds.has(id));
      const deletedIds = [...prevIds].filter((id) => !newIds.has(id));
      const updatedIds = response.toolRecords
        .filter((r) => r.status === 'success' && r.toolName !== 'create_elements' && r.toolName !== 'delete_elements')
        .flatMap((r) => r.affectedIds);

      const hasMutation = addedIds.length > 0 || deletedIds.length > 0 || updatedIds.length > 0;
      const summaryParts: string[] = [];
      if (addedIds.length) summaryParts.push(`新增 ${addedIds.length}`);
      if (updatedIds.length) summaryParts.push(`修改 ${updatedIds.length}`);
      if (deletedIds.length) summaryParts.push(`删除 ${deletedIds.length}`);

      const logEntry = createExecutionLog({
        provider: runtime.id,
        model: config.provider === 'mock' ? 'mock-agent' : config.model,
        userPrompt,
        assistantReply: response.reply,
        contextMode: response.contextMode,
        contextStats: response.contextStats,
        toolRecords: response.toolRecords,
        diff: {
          addedIds,
          updatedIds,
          deletedIds,
          summary: summaryParts.length > 0 ? summaryParts.join('，') : '仅读取分析，未改写',
        },
        beforeSnapshot: hasMutation ? beforeSnapshot : undefined,
      });

      setLogs((prev) => [...prev, logEntry]);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('msg'),
          role: 'assistant',
          content: response.reply,
          timestamp: Date.now(),
          referencedIds: response.referencedIds,
          toolRecords: response.toolRecords,
          logId: logEntry.id,
        },
      ]);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => [
        ...prev,
        {
          id: generateId('msg'),
          role: 'assistant',
          timestamp: Date.now(),
          content: `请求调用失败：${errMsg}\n\n（画布数据未受损；如果当前没有网络或 Key 额度不足，可在右上角设置切换到「本地 Mock」模式继续演示。）`,
        },
      ]);
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmPending = () => {
    if (!pendingConfirmation) return;
    const beforeSnapshot = elements.map((e) => ({ ...e }));
    const execResult = executeToolCallsBatch(elements, pendingConfirmation.toolCalls);
    const errors = execResult.records.filter((record) => record.status === 'error');
    const errorText = errors
      .map((record) => `${record.toolName}: ${record.errorCode ? `${record.errorCode} ` : ''}${record.message}`)
      .join('；');
    const resultMessage = execResult.anySuccess
      ? `已确认并完成改写：${execResult.diff.summary}。${
          errors.length > 0 ? `其中 ${errors.length} 个工具失败：${errorText}。` : ''
        }若不满意可点击右上角「撤销AI」一键回退。`
      : `确认执行失败：${errorText || '没有工具成功执行'}。画布保持原状。`;

    setElements(execResult.nextElements);
    setSelectedIds([]);

    const logEntry = createExecutionLog({
      provider: config.provider,
      model: config.provider === 'mock' ? 'mock-agent' : config.model,
      userPrompt: pendingConfirmation.userPrompt,
      assistantReply: execResult.anySuccess ? '用户已确认执行大范围改写。' : '用户已确认执行，但工具调用失败，画布未改变。',
      contextMode: pendingConfirmation.contextMode,
      contextStats: pendingConfirmation.contextStats,
      toolRecords: execResult.records,
      diff: execResult.diff,
      beforeSnapshot: execResult.anySuccess ? beforeSnapshot : undefined,
    });

    setLogs((prev) => [...prev, logEntry]);
    setMessages((prev) => [
      ...prev,
      {
        id: generateId('msg'),
        role: 'assistant',
        timestamp: Date.now(),
        content: resultMessage,
        referencedIds: pendingConfirmation.affectedIds,
        toolRecords: execResult.records,
        logId: logEntry.id,
      },
    ]);
    flashHighlight(pendingConfirmation.affectedIds);
    setPendingConfirmation(null);
  };

  const handleRejectPending = () => {
    if (!pendingConfirmation) return;
    const logEntry = createExecutionLog({
      provider: config.provider,
      model: config.provider === 'mock' ? 'mock-agent' : config.model,
      userPrompt: pendingConfirmation.userPrompt,
      assistantReply: '用户已拦截取消本次大范围改写。',
      contextMode: pendingConfirmation.contextMode,
      contextStats: pendingConfirmation.contextStats,
      toolRecords: pendingConfirmation.toolCalls.map((c) => ({
        id: c.id,
        toolName: c.name,
        args: c.args,
        status: 'rejected',
        message: '被用户人工确认拦截，未改写画布',
        affectedIds: pendingConfirmation.affectedIds,
      })),
    });
    setLogs((prev) => [...prev, logEntry]);
    setMessages((prev) => [
      ...prev,
      {
        id: generateId('msg'),
        role: 'assistant',
        timestamp: Date.now(),
        content: '已拦截取消本次大范围改写，画布保持原状未受任何影响。',
      },
    ]);
    setPendingConfirmation(null);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ elements, logs }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agent-canvas-snapshot-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="w-screen h-screen flex flex-col bg-slate-100 overflow-hidden">
      {/* 顶部全局导航栏 */}
      <header className="h-12 shrink-0 bg-white border-b border-slate-200 px-4 flex items-center justify-between z-30">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-sm">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="font-semibold text-sm text-slate-900">Agent 可读可改协同画布</span>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
            纯自研 DOM + SVG 画布 · 本地持久化
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              setElements(createMessyFlowSample());
              setSelectedIds([]);
            }}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition"
          >
            <Layers className="w-3.5 h-3.5 text-indigo-600" />
            杂乱流程样例
          </button>
          <button
            type="button"
            onClick={() => {
              setElements(createLargeCanvasSample());
              setSelectedIds([]);
            }}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition"
            title="加载18个元素测试大画布摘要与关键词裁剪"
          >
            <Network className="w-3.5 h-3.5 text-emerald-600" />
            大图裁剪样例(18元素)
          </button>
          <button
            type="button"
            onClick={() => {
              setElements([]);
              setSelectedIds([]);
            }}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-red-50 hover:text-red-600 hover:border-red-200 text-slate-700 transition"
          >
            <Eraser className="w-3.5 h-3.5" />
            清空画布
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition"
            title="导出当前画布与日志 JSON"
          >
            <Download className="w-3.5 h-3.5" />
            导出JSON
          </button>
        </div>
      </header>

      {/* 主体左右分栏：左侧自研画布 + 右侧 Agent 对话面板 */}
      <main className="flex-1 flex min-h-0">
        <CanvasBoard
          elements={elements}
          selectedIds={selectedIds}
          highlightedIds={highlightedIds}
          isReadOnly={isBusy}
          onChangeElements={setElements}
          onChangeSelectedIds={setSelectedIds}
        />
        <ChatPanel
          messages={messages}
          logs={logs}
          config={config}
          isBusy={isBusy}
          selectedCount={selectedIds.length}
          totalCount={elements.length}
          contextPreviewLabel={contextPreview.statsLabel}
          pendingConfirmation={pendingConfirmation}
          canUndoAgent={latestUndoableLogIndex !== -1 && !isBusy}
          onSendMessage={handleSendMessage}
          onUpdateConfig={setConfig}
          onConfirmPending={handleConfirmPending}
          onRejectPending={handleRejectPending}
          onUndoLastAgent={handleUndoLastAgent}
          onHighlightElementIds={flashHighlight}
          onClearChat={() => {
            setMessages(INITIAL_MESSAGES);
            setPendingConfirmation(null);
          }}
        />
      </main>
    </div>
  );
}

export default App;
