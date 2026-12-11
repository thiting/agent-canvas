import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Undo2,
  XCircle,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentExecutionLog,
  ChatMessage,
  PendingConfirmation,
  ProviderKind,
} from '../types/canvas';

interface ChatPanelProps {
  messages: ChatMessage[];
  logs: AgentExecutionLog[];
  config: AgentConfig;
  isBusy: boolean;
  selectedCount: number;
  totalCount: number;
  contextPreviewLabel: string;
  pendingConfirmation: PendingConfirmation | null;
  canUndoAgent: boolean;
  onSendMessage: (prompt: string) => void;
  onUpdateConfig: (next: AgentConfig) => void;
  onConfirmPending: () => void;
  onRejectPending: () => void;
  onUndoLastAgent: () => void;
  onHighlightElementIds: (ids: string[]) => void;
  onClearChat: () => void;
}

const QUICK_PROMPTS = [
  { label: '空白生成架构图', text: '请从空白生成一张包含三层结构和连线的「智能协同画布」系统架构流程图' },
  { label: '解释选中流程', text: '请分析我当前选中的这组元素在干什么，流程关系是什么？' },
  { label: '整理成三层', text: '请帮我把当前选中（或现有）元素整理成结构清晰的三层布局，并补充必要连线' },
  { label: '测试非法拦截', text: '请测试拦截：尝试用非法坐标(-500, 9999)和空文本修改或创建元素' },
];

export const ChatPanel: React.FC<ChatPanelProps> = ({
  messages,
  logs,
  config,
  isBusy,
  selectedCount,
  totalCount,
  contextPreviewLabel,
  pendingConfirmation,
  canUndoAgent,
  onSendMessage,
  onUpdateConfig,
  onConfirmPending,
  onRejectPending,
  onUndoLastAgent,
  onHighlightElementIds,
  onClearChat,
}) => {
  const [input, setInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [expandedToolMsgId, setExpandedToolMsgId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, pendingConfirmation, isBusy]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    setInput('');
    onSendMessage(trimmed);
  };

  const switchProviderPreset = (provider: ProviderKind) => {
    if (provider === 'deepseek') {
      onUpdateConfig({
        ...config,
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
      });
    } else if (provider === 'openai_compatible') {
      onUpdateConfig({
        ...config,
        provider: 'openai_compatible',
        // 从 DeepSeek 切换过来时，不能继续沿用 DeepSeek 的 baseUrl。
        baseUrl:
          !config.baseUrl || config.baseUrl === 'https://api.deepseek.com'
            ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
            : config.baseUrl,
        model: config.model === 'deepseek-chat' ? 'qwen-plus' : config.model,
      });
    } else {
      onUpdateConfig({
        ...config,
        provider: 'mock',
      });
    }
  };

  return (
    <aside className="w-[410px] shrink-0 h-full bg-white border-l border-slate-200 flex flex-col">
      {/* 顶部标题与模型/日志控制栏 */}
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900">Agent 画布协作者</div>
              <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <span
                  className={`inline-block w-1.5 h-1.5 rounded-full ${
                    config.provider === 'mock' ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                />
                {config.provider === 'mock'
                  ? '本地 Mock 演示模式'
                  : `${config.provider === 'deepseek' ? 'DeepSeek' : '兼容接口'} · ${config.model}`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onUndoLastAgent}
              disabled={!canUndoAgent}
              title="撤销最近一次 Agent 改写"
              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition ${
                canUndoAgent
                  ? 'bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200'
                  : 'text-slate-300 cursor-not-allowed'
              }`}
            >
              <Undo2 className="w-3.5 h-3.5" />
              撤销AI
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLogs((v) => !v);
                setShowSettings(false);
              }}
              title="查看执行与 Diff 日志"
              className={`p-1.5 rounded-lg transition ${
                showLogs ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <History className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSettings((v) => !v);
                setShowLogs(false);
              }}
              title="模型与 API 设置"
              className={`p-1.5 rounded-lg transition ${
                showSettings ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 画布感知窗口状态条 */}
        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg px-2.5 py-1">
          <span>感知策略：{contextPreviewLabel}</span>
          <span className="font-mono text-slate-500">
            选中 {selectedCount} / 总计 {totalCount}
          </span>
        </div>
      </div>

      {/* 可折叠：模型设置抽屉 */}
      {showSettings && (
        <div className="p-3.5 border-b border-slate-200 bg-slate-50 space-y-2.5 text-xs">
          <div className="flex items-center justify-between font-medium text-slate-800">
            <span>Agent Runtime 协议切换</span>
            <button
              type="button"
              onClick={onClearChat}
              className="text-[11px] text-slate-500 hover:text-red-600"
            >
              清空对话记录
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: 'deepseek', label: 'DeepSeek' },
                { id: 'openai_compatible', label: '自定义模型' },
                { id: 'mock', label: '本地 Mock' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => switchProviderPreset(item.id)}
                className={`py-1.5 rounded-lg border font-medium transition ${
                  config.provider === item.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {config.provider !== 'mock' && (
            <div className="space-y-2 pt-1">
              <div>
                <label className="block text-[11px] text-slate-500 mb-0.5">API Key（仅存本地浏览器）</label>
                <input
                  type="password"
                  value={config.apiKey}
                  onChange={(e) => onUpdateConfig({ ...config, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white outline-none focus:border-slate-500 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Base URL</label>
                  <input
                    type="text"
                    value={config.baseUrl}
                    onChange={(e) => onUpdateConfig({ ...config, baseUrl: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-lg border border-slate-200 bg-white outline-none focus:border-slate-500 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-0.5">Model 名称</label>
                  <input
                    type="text"
                    value={config.model}
                    onChange={(e) => onUpdateConfig({ ...config, model: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-lg border border-slate-200 bg-white outline-none focus:border-slate-500 font-mono text-[11px]"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 可折叠：执行日志 & Diff 抽屉 */}
      {showLogs && (
        <div className="max-h-64 overflow-y-auto p-3 border-b border-slate-200 bg-slate-50 space-y-2 text-xs">
          <div className="font-semibold text-slate-800 flex items-center justify-between">
            <span>Agent 执行审计日志 ({logs.length})</span>
            <span className="text-[11px] font-normal text-slate-500">刷新不丢失</span>
          </div>
          {logs.length === 0 ? (
            <div className="text-slate-400 py-4 text-center">暂无执行记录</div>
          ) : (
            logs
              .slice()
              .reverse()
              .map((log) => (
                <div
                  key={log.id}
                  className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      {new Date(log.timestamp).toLocaleTimeString()} · {log.model}
                    </span>
                    {log.undone && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">已撤销</span>
                    )}
                  </div>
                  <div className="text-slate-800 font-medium truncate">问：{log.userPrompt}</div>
                  <div className="text-[11px] text-slate-600">
                    感知：{log.contextStats} | Diff：{log.diff?.summary || '无修改'}
                  </div>
                </div>
              ))
          )}
        </div>
      )}

      {/* 对话消息流 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap ${
                msg.role === 'user'
                  ? 'bg-slate-900 text-white rounded-br-sm'
                  : 'bg-slate-100 text-slate-800 rounded-bl-sm border border-slate-200/70'
              }`}
            >
              {renderTextWithElementBadges(msg.content, onHighlightElementIds)}
            </div>

            {/* 引用的画布元素快捷定位标签 */}
            {msg.role === 'assistant' && msg.referencedIds && msg.referencedIds.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1 max-w-[92%]">
                <span className="text-[11px] text-slate-400">涉及元素：</span>
                {msg.referencedIds.slice(0, 8).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onHighlightElementIds([id])}
                    className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 transition"
                  >
                    #{id}
                  </button>
                ))}
              </div>
            )}

            {/* 工具调用明细折叠卡片 */}
            {msg.role === 'assistant' && msg.toolRecords && msg.toolRecords.length > 0 && (
              <div className="mt-1.5 w-[92%]">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedToolMsgId(expandedToolMsgId === msg.id ? null : msg.id)
                  }
                  className="flex items-center gap-1.5 text-[11px] text-slate-500 hover:text-slate-800"
                >
                  <span>调用了 {msg.toolRecords.length} 个画布工具</span>
                  {expandedToolMsgId === msg.id ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>

                {expandedToolMsgId === msg.id && (
                  <div className="mt-1.5 space-y-1.5">
                    {msg.toolRecords.map((rec) => (
                      <div
                        key={rec.id}
                        className={`p-2 rounded-lg border text-[11px] ${
                          rec.status === 'success'
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                            : rec.status === 'error'
                              ? 'bg-red-50/70 border-red-200 text-red-900'
                              : 'bg-amber-50/70 border-amber-200 text-amber-900'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono font-semibold">
                          <span className="flex items-center gap-1">
                            {rec.status === 'success' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            ) : rec.status === 'error' ? (
                              <XCircle className="w-3.5 h-3.5 text-red-600" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                            )}
                            {rec.toolName}
                          </span>
                          {rec.errorCode && <span className="text-[10px]">{rec.errorCode}</span>}
                        </div>
                        <div className="mt-1 text-[11px]">{rec.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {/* 大范围改写人工确认拦截卡片 */}
        {pendingConfirmation && (
          <div className="p-3 rounded-xl border-2 border-amber-400 bg-amber-50 space-y-2 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-amber-900">
              <ShieldAlert className="w-4 h-4 text-amber-600" />
              {pendingConfirmation.title}
            </div>
            <p className="text-amber-800 leading-relaxed">{pendingConfirmation.description}</p>
            <div className="flex flex-wrap gap-1">
              {pendingConfirmation.affectedIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onHighlightElementIds([id])}
                  className="px-1.5 py-0.5 rounded bg-white border border-amber-300 font-mono text-[11px] text-amber-900"
                >
                  #{id}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onConfirmPending}
                className="flex-1 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium transition"
              >
                确认执行改写
              </button>
              <button
                type="button"
                onClick={onRejectPending}
                className="flex-1 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-medium transition"
              >
                拦截取消
              </button>
            </div>
          </div>
        )}

        {isBusy && (
          <div className="flex items-center gap-2 text-xs text-slate-500 px-1">
            <Sparkles className="w-3.5 h-3.5 animate-spin text-indigo-500" />
            <span>Agent 正在感知画布并规划工具调用...</span>
          </div>
        )}
      </div>

      {/* 快捷指令 + 输入框 */}
      <div className="p-3 border-t border-slate-200 bg-slate-50/70 space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q.label}
              type="button"
              disabled={isBusy}
              onClick={() => onSendMessage(q.text)}
              className="text-[11px] px-2 py-1 rounded-lg bg-white border border-slate-200 text-slate-600 hover:border-slate-400 hover:text-slate-900 transition disabled:opacity-50"
            >
              {q.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              selectedCount > 0
                ? `已选中 ${selectedCount} 个元素，可直接问“这组在干什么”或“整理成三层”...`
                : '输入指令，如：从空白生成三层结构图（Enter 发送）'
            }
            className="flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-slate-900"
          />
          <button
            type="submit"
            disabled={isBusy || !input.trim()}
            className="h-[52px] px-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white flex items-center justify-center transition"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </aside>
  );
};

function renderTextWithElementBadges(text: string, onClickId: (ids: string[]) => void) {
  const parts = text.split(/(\[[a-zA-Z0-9_-]+\])/g);
  return parts.map((part, idx) => {
    const match = part.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (match) {
      const id = match[1];
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onClickId([id])}
          className="inline-flex items-center mx-0.5 px-1.5 py-0.2 rounded bg-blue-100/90 text-blue-800 font-mono text-[11px] hover:bg-blue-200 transition"
        >
          {id}
        </button>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}
