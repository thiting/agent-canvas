import OpenAI from 'openai';
import type {
  AgentConfig,
  CanvasElement,
  PendingConfirmation,
  ToolExecutionRecord,
} from '../types/canvas';
import { buildCanvasContext } from '../engine/canvasContext';
import {
  CANVAS_TOOL_SPECS,
  checkNeedsHumanConfirmation,
  executeToolCallsBatch,
  isNodeElement,
} from '../engine/canvasStore';

export interface AgentTurnRequest {
  userPrompt: string;
  elements: CanvasElement[];
  selectedIds: string[];
  historyMessages: Array<{ role: 'user' | 'assistant'; content: string }>;
  config: AgentConfig;
}

export interface AgentTurnResponse {
  reply: string;
  nextElements: CanvasElement[];
  toolRecords: ToolExecutionRecord[];
  referencedIds: string[];
  contextMode: 'full' | 'summary_clipped';
  contextStats: string;
  pendingConfirmation?: PendingConfirmation;
}

export interface IAgentRuntime {
  readonly id: string;
  readonly label: string;
  runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse>;
}

const SYSTEM_PROMPT = `你是集成在「Agent协同画布」中的智能画布助手。你可以读取当前画布状态，并通过调用工具直接修改画布。

【规则与约束】
1. 每次回答必须基于收到的「画布上下文 JSON」，不要凭空捏造不存在的节点 ID。
2. 当需要新增、修改、删除、连线或整理布局时，请调用对应的工具：
   - create_elements（坐标 x/y 范围 0~4000，width 40~1200，height 28~1000，text 不可为空）
   - update_elements（修改已有节点文本、位置、尺寸或颜色，text 不可为空）
   - delete_elements（删除节点及关联连线）
   - connect_elements（连接两个已有节点）
   - layout_elements（整理布局：layers/grid/row；若用户要求“整理成三层”等分层要求，可在 groups 参数中明确传入每一层的节点 ID 二维数组）
3. 回复用户时，请务必用方括号标出你读取、分析或修改到的元素 ID（例如 [n_ctx]、[el_123]），方便用户在画布上定位高亮。
4. 若工具返回错误（例如坐标非法、文本为空、ID 重复或找不到），请如实向用户解释失败原因，并提示画布未受损。
5. 如果用户只是提问分析（例如“这组流程在干什么”），不要擅自调用修改类工具，直接结合元素内容与连线给出清晰解答。
6. 若用户要求从空白生成结构图/流程图/思维导图，请规划好合理坐标（例如水平间距 220、垂直间距 130，避免重叠）一次性创建节点并连线。`;

/**
 * 真实大模型 Runtime：基于 OpenAI SDK，兼容 DeepSeek、通义千问、智谱、OpenAI 等接口
 */
export class OpenAICompatibleRuntime implements IAgentRuntime {
  readonly id = 'openai_compatible';
  readonly label = '真实大模型 (OpenAI 兼容协议)';

  async runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
    if (!req.config.apiKey.trim()) {
      throw new Error('请先在右上角设置中填写有效的 API Key，或切换到「本地 Mock 演示模式」。');
    }

    const ctxPacket = buildCanvasContext(req.elements, req.selectedIds, req.userPrompt);
    const client = new OpenAI({
      apiKey: req.config.apiKey.trim(),
      baseURL: req.config.baseUrl.trim() || 'https://api.deepseek.com',
      dangerouslyAllowBrowser: true,
    });

    const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = CANVAS_TOOL_SPECS.map((spec) => ({
      type: 'function',
      function: {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
      },
    }));

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...req.historyMessages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      })),
      {
        role: 'user',
        content: `【当前画布上下文 (${ctxPacket.statsLabel})】\n\`\`\`json\n${ctxPacket.promptContextText}\n\`\`\`\n\n【用户指令】\n${req.userPrompt}`,
      },
    ];

    let workingElements = req.elements;
    const allToolRecords: ToolExecutionRecord[] = [];
    // 记录本轮前面已经成功执行的低风险调用。若后面出现高风险调用，
    // 需要把它们一起挂起并重放，否则确认时前面创建的节点会丢失。
    const executedCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    let finalReply = '';

    // 最多 4 轮工具循环（含创建后继续连线、或纠错重试）
    for (let step = 0; step < 4; step++) {
      const completion = await client.chat.completions.create({
        model: req.config.model.trim() || 'deepseek-chat',
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0.3,
      });

      const choice = completion.choices[0];
      const msg = choice?.message;
      if (!msg) {
        throw new Error('模型未返回有效响应。');
      }

      messages.push(msg as OpenAI.Chat.Completions.ChatCompletionMessageParam);

      const rawCalls = msg.tool_calls || [];
      if (rawCalls.length === 0) {
        finalReply = msg.content || '已完成处理。';
        break;
      }

      const parsedCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
      for (const tc of rawCalls) {
        if (tc.type !== 'function') continue;
        let parsedArgs: Record<string, unknown> = {};
        try {
          const rawArgs: unknown = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          // 模型可能返回 null、数组或原始值；统一收敛为空对象，
          // 交给 executeToolCallsBatch 返回结构化错误，而不是让 Runtime 崩溃。
          if (typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)) {
            parsedArgs = rawArgs as Record<string, unknown>;
          }
        } catch {
          parsedArgs = {};
        }
        parsedCalls.push({
          id: tc.id,
          name: tc.function.name,
          args: parsedArgs,
        });
      }

      // 安全护栏：大范围删除或大范围重排，挂起交由人工确认
      const pending = checkNeedsHumanConfirmation(
        workingElements,
        parsedCalls,
        req.userPrompt,
        msg.content || 'Agent 请求执行较大范围画布改写，请确认后生效。',
        ctxPacket.mode,
        ctxPacket.statsLabel
      );

      if (pending) {
        const pendingCalls = [...executedCalls, ...parsedCalls];
        const pendingAffectedIds = Array.from(
          new Set([
            ...allToolRecords
              .filter((record) => record.status === 'success')
              .flatMap((record) => record.affectedIds),
            ...pending.affectedIds,
          ])
        );
        const priorRecords: ToolExecutionRecord[] = allToolRecords.map((record) =>
          record.status === 'success'
            ? {
                ...record,
                status: 'pending_confirmation' as const,
                message: '等待用户确认后统一执行（本轮前面的成功调用也一并挂起）',
              }
            : record
        );

        return {
          reply:
            msg.content?.trim() ||
            `已规划改写方案，但检测到较大范围改动（${pending.description}），请先在下方确认后再执行。`,
          // 本轮所有改动都尚未应用到画布；确认后从当前画布统一重放 pendingCalls。
          nextElements: req.elements,
          toolRecords: [
            ...priorRecords,
            ...parsedCalls.map((c) => ({
              id: c.id,
              toolName: c.name,
              args: c.args,
              status: 'pending_confirmation' as const,
              message: '等待用户确认执行',
              affectedIds: pending.affectedIds,
            })),
          ],
          referencedIds: pendingAffectedIds,
          contextMode: ctxPacket.mode,
          contextStats: ctxPacket.statsLabel,
          pendingConfirmation: {
            ...pending,
            toolCalls: pendingCalls,
            affectedIds: pendingAffectedIds,
          },
        };
      }

      const execResult = executeToolCallsBatch(workingElements, parsedCalls);
      workingElements = execResult.nextElements;
      allToolRecords.push(...execResult.records);
      execResult.records.forEach((record, index) => {
        const call = parsedCalls[index];
        if (record.status === 'success' && call) {
          executedCalls.push(call);
        }
      });

      // 把工具执行结果喂回给大模型
      for (const rec of execResult.records) {
        messages.push({
          role: 'tool',
          tool_call_id: rec.id,
          content: JSON.stringify({
            ok: rec.status === 'success',
            errorCode: rec.errorCode,
            message: rec.message,
            affectedIds: rec.affectedIds,
          }),
        });
      }

      // 如果下一轮不再继续调用或已是最后一步，让模型总结；否则继续循环
      if (step === 3) {
        const summaryRes = await client.chat.completions.create({
          model: req.config.model.trim() || 'deepseek-chat',
          messages,
          temperature: 0.3,
        });
        finalReply = summaryRes.choices[0]?.message?.content || '工具执行完成。';
      }
    }

    const referencedIds = collectReferencedIds(finalReply, allToolRecords);

    return {
      reply: finalReply || '已完成处理。',
      nextElements: workingElements,
      toolRecords: allToolRecords,
      referencedIds,
      contextMode: ctxPacket.mode,
      contextStats: ctxPacket.statsLabel,
    };
  }
}

/**
 * 本地 Mock Runtime：用于无网络答辩兜底、自动化测试与异常工具拦截演示
 */
export class MockAgentRuntime implements IAgentRuntime {
  readonly id = 'mock';
  readonly label = '本地 Mock 演示模式 (零网络可用)';

  async runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
    await new Promise((r) => setTimeout(r, 420));
    const prompt = req.userPrompt.trim();
    const ctxPacket = buildCanvasContext(req.elements, req.selectedIds, prompt);
    const nodes = req.elements.filter(isNodeElement);
    const selectedNodes = nodes.filter((n) => req.selectedIds.includes(n.id));

    // 1. 故意测试非法参数拦截（演示工具失败不破坏画布）
    if (prompt.includes('非法坐标') || prompt.includes('错误测试') || prompt.includes('测试拦截')) {
      const badCalls = [
        {
          id: 'mock_err_1',
          name: 'create_elements',
          args: {
            elements: [{ id: 'bad_node', type: 'shape', x: -500, y: 9999, text: '越界节点' }],
          },
        },
        {
          id: 'mock_err_2',
          name: 'create_elements',
          args: {
            elements: [{ id: 'bad_empty', type: 'sticky', x: 100, y: 100, text: '   ' }],
          },
        },
      ];
      if (nodes.length > 0) {
        badCalls.push({
          id: 'mock_err_3',
          name: 'create_elements',
          args: {
            elements: [{ id: nodes[0].id, type: 'shape', x: 120, y: 120, text: '重复ID测试' } as never],
          },
        });
      }
      const res = executeToolCallsBatch(req.elements, badCalls);
      return {
        reply:
          `【Mock 安全测试】已模拟触发工具校验拦截：\n` +
          res.records.map((r) => `- \`${r.toolName}\` 拒绝执行 (${r.errorCode})：${r.message}`).join('\n') +
          `\n画布数据保持完整未受损。`,
        nextElements: res.nextElements,
        toolRecords: res.records,
        referencedIds: [],
        contextMode: ctxPacket.mode,
        contextStats: ctxPacket.statsLabel,
      };
    }

    // 2. 从空白生成结构图 / 流程图 / 思维导图
    if (prompt.includes('空白') || prompt.includes('生成') || prompt.includes('结构图') || prompt.includes('流程图')) {
      const calls = [
        {
          id: 'mock_c1',
          name: 'create_elements',
          args: {
            elements: [
              { id: 'arch_title', type: 'text', x: 250, y: 40, width: 320, height: 42, text: 'Agent 协同画布三层架构图', fontSize: 20 },
              { id: 'arch_ui', type: 'shape', x: 140, y: 120, width: 200, height: 76, text: '表现层：DOM 画布 & 对话面板', fill: '#e0f2fe', stroke: '#0284c7' },
              { id: 'arch_ctx', type: 'sticky', x: 420, y: 115, width: 190, height: 86, text: '感知摘要器\n大图自动裁剪上下文', fill: '#fef08a', stroke: '#eab308' },
              { id: 'arch_rt', type: 'shape', x: 140, y: 260, width: 200, height: 76, text: '决策层：可替换 Agent Runtime', fill: '#ede9fe', stroke: '#7c3aed' },
              { id: 'arch_guard', type: 'shape', x: 420, y: 260, width: 200, height: 76, text: '安检层：参数校验与人工拦截', fill: '#fee2e2', stroke: '#dc2626' },
              { id: 'arch_store', type: 'shape', x: 280, y: 400, width: 220, height: 76, text: '数据层：Diff 日志 + 本地持久化', fill: '#dcfce7', stroke: '#16a34a' },
            ],
          },
        },
        {
          id: 'mock_c2',
          name: 'connect_elements',
          args: {
            connections: [
              { fromId: 'arch_ui', toId: 'arch_ctx', label: '读取状态' },
              { fromId: 'arch_ctx', toId: 'arch_rt', label: '上下文' },
              { fromId: 'arch_rt', toId: 'arch_guard', label: 'ToolCall' },
              { fromId: 'arch_guard', toId: 'arch_store', label: '合法写入' },
              { fromId: 'arch_store', toId: 'arch_ui', label: '刷新视图' },
            ],
          },
        },
      ];
      const res = executeToolCallsBatch(req.elements, calls);
      const allIds = res.diff.addedIds;
      return {
        reply: summarizeToolResults(
          res.records,
          `已在画布上为你生成「Agent 协同画布三层架构图」，共创建了 [arch_title]、[arch_ui]、[arch_ctx]、[arch_rt]、[arch_guard]、[arch_store] 等节点并完成连线。你可以继续选中任意节点让我扩写或调整布局。`
        ),
        nextElements: res.nextElements,
        toolRecords: res.records,
        referencedIds: allIds,
        contextMode: ctxPacket.mode,
        contextStats: ctxPacket.statsLabel,
      };
    }

    // 3. 整理成三层 / 自动整理布局
    if (prompt.includes('三层') || prompt.includes('整理') || prompt.includes('排版') || prompt.includes('布局')) {
      const targetList = selectedNodes.length > 0 ? selectedNodes : nodes;
      if (targetList.length === 0) {
        return {
          reply: '当前画布上还没有节点可以整理。你可以先手动拖几个节点，或者让我帮你从空白生成一张结构图。',
          nextElements: req.elements,
          toolRecords: [],
          referencedIds: [],
          contextMode: ctxPacket.mode,
          contextStats: ctxPacket.statsLabel,
        };
      }

      const ids = targetList.map((n) => n.id);
      // 尽量拆成三层
      const layerSize = Math.max(1, Math.ceil(ids.length / 3));
      const groups: string[][] = [];
      for (let i = 0; i < ids.length; i += layerSize) {
        groups.push(ids.slice(i, i + layerSize));
      }

      const calls = [
        {
          id: 'mock_layout_1',
          name: 'layout_elements',
          args: {
            targetIds: ids,
            mode: 'layers',
            groups,
            startX: 110,
            startY: 80,
          },
        },
      ];

      const pending = checkNeedsHumanConfirmation(
        req.elements,
        calls,
        prompt,
        `Mock Agent 计划将 ${ids.map((id) => `[${id}]`).join('、')} 整理为分层结构。`,
        ctxPacket.mode,
        ctxPacket.statsLabel
      );

      if (pending) {
        return {
          reply: `我理解你希望把 ${ids.map((id) => `[${id}]`).join('、')} 按三层结构整理整齐。由于涉及 ${ids.length} 个节点的重排，请先在下方确认执行。`,
          nextElements: req.elements,
          toolRecords: [
            {
              id: 'mock_layout_1',
              toolName: 'layout_elements',
              args: calls[0].args,
              status: 'pending_confirmation',
              message: '等待用户确认执行大范围重排',
              affectedIds: ids,
            },
          ],
          referencedIds: ids,
          contextMode: ctxPacket.mode,
          contextStats: ctxPacket.statsLabel,
          pendingConfirmation: pending,
        };
      }

      const res = executeToolCallsBatch(req.elements, calls);
      return {
        reply: summarizeToolResults(
          res.records,
          `已按三层结构重新整理好 ${ids.map((id) => `[${id}]`).join('、')} 的位置！`
        ),
        nextElements: res.nextElements,
        toolRecords: res.records,
        referencedIds: ids,
        contextMode: ctxPacket.mode,
        contextStats: ctxPacket.statsLabel,
      };
    }

    // 4. 删除选中或指定节点
    if (prompt.includes('删除') || prompt.includes('删掉') || prompt.includes('清空')) {
      const targetIds = selectedNodes.length > 0 ? selectedNodes.map((n) => n.id) : nodes.slice(0, 3).map((n) => n.id);
      if (targetIds.length === 0) {
        return {
          reply: '当前画布已经是空的了，没有需要删除的元素。',
          nextElements: req.elements,
          toolRecords: [],
          referencedIds: [],
          contextMode: ctxPacket.mode,
          contextStats: ctxPacket.statsLabel,
        };
      }
      const calls = [{ id: 'mock_del_1', name: 'delete_elements', args: { ids: targetIds } }];
      const pending = checkNeedsHumanConfirmation(
        req.elements,
        calls,
        prompt,
        `即将删除 ${targetIds.map((id) => `[${id}]`).join('、')}。`,
        ctxPacket.mode,
        ctxPacket.statsLabel
      );
      if (pending) {
        return {
          reply: `检测到你要删除 ${targetIds.map((id) => `[${id}]`).join('、')}（共 ${targetIds.length} 个节点及关联连线），为防误删，请先确认！`,
          nextElements: req.elements,
          toolRecords: [
            {
              id: 'mock_del_1',
              toolName: 'delete_elements',
              args: { ids: targetIds },
              status: 'pending_confirmation',
              message: '等待用户确认大范围删除',
              affectedIds: targetIds,
            },
          ],
          referencedIds: targetIds,
          contextMode: ctxPacket.mode,
          contextStats: ctxPacket.statsLabel,
          pendingConfirmation: pending,
        };
      }
      const res = executeToolCallsBatch(req.elements, calls);
      return {
        reply: summarizeToolResults(
          res.records,
          `已删除元素 ${targetIds.map((id) => `[${id}]`).join('、')}。`
        ),
        nextElements: res.nextElements,
        toolRecords: res.records,
        referencedIds: res.diff.deletedIds,
        contextMode: ctxPacket.mode,
        contextStats: ctxPacket.statsLabel,
      };
    }

    // 5. 解释/分析选中这组流程在干什么
    if (selectedNodes.length > 0) {
      const summary = selectedNodes.map((n) => `[${n.id}]「${n.text.replace(/\n/g, ' ')}」`).join('、');
      return {
        reply: `我读取了你当前选中的 ${selectedNodes.length} 个元素：${summary}。\n\n从它们的内容和连线顺序来看，这组元素描述了一个从输入感知、到决策校验、再到落盘更新的完整闭环。如果你希望我把它整理得更整齐，可以直接对我说“帮我整理成三层”。`,
        nextElements: req.elements,
        toolRecords: [],
        referencedIds: selectedNodes.map((n) => n.id),
        contextMode: ctxPacket.mode,
        contextStats: ctxPacket.statsLabel,
      };
    }

    // 默认兜底回答
    return {
      reply:
        `当前处于「本地 Mock 演示模式」，已感知到画布（${ctxPacket.statsLabel}）。\n你可以试试对我说：\n` +
        `1. “从空白生成一张三层架构流程图”\n` +
        `2. 选中几个节点后问我“这组流程在干什么”或“整理成三层”\n` +
        `3. “测试拦截（用非法坐标和空文本改画布）”`,
      nextElements: req.elements,
      toolRecords: [],
      referencedIds: ctxPacket.includedIds.slice(0, 5),
      contextMode: ctxPacket.mode,
      contextStats: ctxPacket.statsLabel,
    };
  }
}

export function getRuntime(config: AgentConfig): IAgentRuntime {
  if (config.provider === 'mock') {
    return new MockAgentRuntime();
  }
  return new OpenAICompatibleRuntime();
}

function summarizeToolResults(records: ToolExecutionRecord[], successText: string): string {
  const errors = records.filter((record) => record.status === 'error');
  const successes = records.filter((record) => record.status === 'success');
  const errorText = errors
    .map((record) => `${record.toolName}: ${record.errorCode ? `${record.errorCode} ` : ''}${record.message}`)
    .join('；');

  if (successes.length === 0) {
    return `未能完成改写：${errorText || '没有工具成功执行'}。画布保持原状。`;
  }
  if (errors.length > 0) {
    return `${successText}；但有 ${errors.length} 个工具执行失败：${errorText}。`;
  }
  return successText;
}

export function collectReferencedIds(reply: string, records: ToolExecutionRecord[]): string[] {
  const set = new Set<string>();
  const matches = reply.matchAll(/\[([a-zA-Z0-9_-]+)\]/g);
  for (const m of matches) {
    set.add(m[1]);
  }
  for (const r of records) {
    if (r.status === 'success' || r.status === 'pending_confirmation') {
      r.affectedIds.forEach((id) => set.add(id));
    }
  }
  return Array.from(set);
}
