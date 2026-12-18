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

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function App() {
  const [elements, setElements] = useState<CanvasElement[]>(() =>
    loadJson<CanvasElement[]>(STORAGE_KEYS.ELEMENTS, createMessyFlowSample())
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    loadJson<string[]>(STORAGE_KEYS.SELECTED, [])
  );
  const [logs, setLogs] = useState<AgentExecutionLog[]>(() =>
    loadJson<AgentExecutionLog[]>(STORAGE_KEYS.LOGS, [])
  );
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    loadJson<ChatMessage[]>(STORAGE_KEYS.MESSAGES, INITIAL_MESSAGES)
  );
  const [config, setConfig] = useState<AgentConfig>(() =>
    loadJson<AgentConfig>(STORAGE_KEYS.CONFIG, DEFAULT_CONFIG)
  );

  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [isBusy, setIsBusy] = useState(false);
    // 保存顶部搜索框里输入的关键词
  const [searchText, setSearchText] = useState('');
  // 本地持久化同步：刷新后画布与 Agent 执行记录不丢失
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.ELEMENTS, JSON.stringify(elements));
  }, [elements]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.SELECTED, JSON.stringify(selectedIds));
  }, [selectedIds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(logs));
  }, [logs]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(messages));
  }, [messages]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(config));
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
  // 根据关键词搜索画布元素，并选中 + 闪烁高亮
  const handleSearchElements = () => {
    const keyword = searchText.trim().toLowerCase(); // 去掉前后空格并统一转小写
    if (!keyword) return; // 没输入内容就直接结束

    // 找出文字或连线标签里包含关键词的元素，并只收集它们的 id
    const matchedIds = elements
      .filter((el) => {
        // 连线元素(edge)只有 label，普通节点才有 text，所以这里分开取
        const content = (el.type === 'edge' ? (el.label ?? '') : el.text).toLowerCase();
        return content.includes(keyword);
      })
      .map((el) => el.id);

    setSelectedIds(matchedIds); // 在画布上选中找到的元素
    flashHighlight(matchedIds); // 触发 2.2 秒黄色闪烁高亮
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

    setElements(execResult.nextElements);
    setSelectedIds([]);

    const logEntry = createExecutionLog({
      provider: config.provider,
      model: config.provider === 'mock' ? 'mock-agent' : config.model,
      userPrompt: pendingConfirmation.userPrompt,
      assistantReply: '用户已确认执行大范围改写。',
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
        content: `已确认并完成改写：${execResult.diff.summary}。若不满意可点击右上角「撤销AI」一键回退。`,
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
                    {/* 关键词搜索定位框 */}
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)} // 每次打字更新关键词
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchElements(); // 按回车直接搜索
              }}
              placeholder="搜节点文字..."
              className="w-28 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 focus:outline-none focus:border-indigo-400"
            />
            <button
              type="button"
              onClick={handleSearchElements} // 点击按钮触发搜索
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition"
            >
              定位
            </button>
          </div>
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
          canUndoAgent={latestUndoableLogIndex !== -1}
          onSendMessage={handleSendMessage}
          onUpdateConfig={setConfig}
          onConfirmPending={handleConfirmPending}
          onRejectPending={handleRejectPending}
          onUndoLastAgent={handleUndoLastAgent}
          onHighlightElementIds={flashHighlight}
          onClearChat={() => setMessages(INITIAL_MESSAGES)}
        />
      </main>
    </div>
  );
}

export default App;
