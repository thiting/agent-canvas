import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const cacheDir = path.join(os.tmpdir(), 'agent-canvas-test-dist');
fs.rmSync(cacheDir, { recursive: true, force: true });
fs.mkdirSync(cacheDir, { recursive: true });

const openaiResolvedUrl = import.meta.resolve('openai');

// 使用 Node.js 原生 stripTypeScriptTypes 将 TS 转为可执行的 ESM (.mjs) 进行自动化测试
const filesToCompile = [
  'src/types/canvas.ts',
  'src/engine/canvasStore.ts',
  'src/engine/canvasContext.ts',
  'src/engine/persistence.ts',
  'src/engine/sampleData.ts',
  'src/runtime/agentRuntime.ts',
];

for (const rel of filesToCompile) {
  const srcPath = path.join(root, rel);
  const code = fs.readFileSync(srcPath, 'utf8');
  const js = stripTypeScriptTypes(code, { mode: 'strip' });
  const outPath = path.join(cacheDir, rel.replace(/^src\//, '').replace(/\.ts$/, '.mjs'));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const fixedEsm = js
    .replace(/from\s+["'](\.\.?\/[^"']+)["']/g, (_, p) => `from "${p}.mjs"`)
    .replace(/from\s+["']openai["']/g, () => `from "${openaiResolvedUrl}"`);

  fs.writeFileSync(outPath, fixedEsm, 'utf8');
}

const toUrl = (rel) => pathToFileURL(path.join(cacheDir, rel)).href;
const store = await import(toUrl('engine/canvasStore.mjs'));
const ctxMod = await import(toUrl('engine/canvasContext.mjs'));
const persistenceMod = await import(toUrl('engine/persistence.mjs'));
const sampleMod = await import(toUrl('engine/sampleData.mjs'));
const runtimeMod = await import(toUrl('runtime/agentRuntime.mjs'));

async function runTests() {
  // 1. 工具创建、连线正常生效
  const r1 = store.executeToolCallsBatch([], [
    {
      id: 't1',
      name: 'create_elements',
      args: {
        elements: [
          { id: 'a', type: 'shape', x: 100, y: 100, text: '输入节点' },
          { id: 'b', type: 'sticky', x: 350, y: 100, text: '处理便签' },
        ],
      },
    },
    {
      id: 't2',
      name: 'connect_elements',
      args: { connections: [{ fromId: 'a', toId: 'b', label: '流转' }] },
    },
  ]);
  assert.equal(r1.anySuccess, true);
  assert.equal(r1.nextElements.length, 3);
  assert.equal(r1.diff.addedIds.length, 3);

  // 2. 持久化数据校验：损坏/非法结构应被过滤，不能让页面崩溃
  const normalizedElements = persistenceMod.normalizeElements([
    { id: 'valid', type: 'shape', x: 10, y: 20, width: 100, height: 50, text: 'OK' },
    { id: 'bad_type', type: 'unknown' },
    null,
    { id: 'valid', type: 'sticky', x: 1, y: 1, text: '重复 ID 应被丢弃' },
  ]);
  assert.equal(normalizedElements.length, 1);
  assert.equal(normalizedElements[0].id, 'valid');
  assert.deepEqual(persistenceMod.normalizeElements({}), []);
  assert.deepEqual(
    persistenceMod.normalizeSelectedIds(['valid', 'missing'], normalizedElements),
    ['valid']
  );
  assert.deepEqual(persistenceMod.normalizeMessages({}), []);
  const fallbackConfig = { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' };
  assert.equal(
    persistenceMod.normalizeConfig({ provider: 'not-a-provider' }, fallbackConfig).provider,
    'mock'
  );
  const normalizedLogs = persistenceMod.normalizeLogs([{ id: 'log_1', toolRecords: [null] }]);
  assert.equal(normalizedLogs.length, 1);
  assert.deepEqual(normalizedLogs[0].toolRecords, []);

  // 3. 坐标非法、文本为空、ID 重复时工具应失败且不写坏画布
  const rErr = store.executeToolCallsBatch(r1.nextElements, [
    {
      id: 'err_coord',
      name: 'create_elements',
      args: { elements: [{ id: 'bad1', type: 'shape', x: -100, y: 5000, text: '越界' }] },
    },
    {
      id: 'err_text',
      name: 'create_elements',
      args: { elements: [{ id: 'bad2', type: 'sticky', x: 120, y: 120, text: '   ' }] },
    },
    {
      id: 'err_dup',
      name: 'create_elements',
      args: { elements: [{ id: 'a', type: 'text', x: 150, y: 150, text: '重复ID' }] },
    },
    {
      id: 'err_update_empty',
      name: 'update_elements',
      args: { updates: [{ id: 'a', text: '' }] },
    },
  ]);
  assert.equal(rErr.anySuccess, false);
  assert.deepEqual(
    rErr.records.map((r) => r.errorCode),
    ['INVALID_COORDS', 'EMPTY_TEXT', 'DUPLICATE_ID', 'EMPTY_TEXT']
  );
  assert.equal(rErr.nextElements.length, 3, '错误工具调用不应污染画布数据');

  // 3. 大画布（>12 元素）自动摘要与关键词裁剪
  const largeElements = sampleMod.createLargeCanvasSample();
  const largeCtx = ctxMod.buildCanvasContext(largeElements, ['n_req'], '检查支付模块和鉴权');
  assert.equal(largeCtx.mode, 'summary_clipped');
  assert.ok(largeCtx.includedIds.length < largeElements.length, '大图不应整张全量塞进上下文');
  assert.ok(largeCtx.includedIds.includes('n_pay'), '应按关键词检索命中订单与支付节点');

  const largePayload = JSON.parse(largeCtx.promptContextText);
  const largeFocusedIds = new Set(largePayload.focusedNodes.map((n) => n.id));
  largePayload.relatedEdges.forEach((edge) => {
    assert.ok(
      largeFocusedIds.has(edge.fromId) && largeFocusedIds.has(edge.toId),
      `裁剪上下文中的连线 ${edge.id} 两端都必须在 focusedNodes 中`
    );
  });

  // 选中的是连线时，应把 fromId / toId 两端节点一起带入
  const edgeCtx = ctxMod.buildCanvasContext(largeElements, ['e_4'], '');
  const edgePayload = JSON.parse(edgeCtx.promptContextText);
  const edgeFocusedIds = new Set(edgePayload.focusedNodes.map((n) => n.id));
  assert.ok(edgeFocusedIds.has('n_guard') && edgeFocusedIds.has('n_store'), '选中连线应带入两端节点');

  // stale selectedIds 不应继续发给模型
  const staleCtx = ctxMod.buildCanvasContext(largeElements, ['missing_id'], '');
  const stalePayload = JSON.parse(staleCtx.promptContextText);
  assert.deepEqual(stalePayload.selectedIds, [], '不存在的 selectedId 应被过滤');

  // 4. 大范围删除与重排应触发人工确认拦截
  const confirmDel = store.checkNeedsHumanConfirmation(
    largeElements,
    [{ id: 'd1', name: 'delete_elements', args: { ids: ['n_req', 'n_ctx', 'n_llm'] } }],
    '删掉这三个',
    'draft',
    'summary_clipped',
    'stats'
  );
  assert.ok(confirmDel !== null, '批量删除 >=3 个应触发人工确认');

  // 模型把大删除拆成多个单条调用，也必须累计触发确认
  const confirmCumulative = store.checkNeedsHumanConfirmation(
    largeElements,
    ['n_req', 'n_ctx', 'n_llm', 'n_guard', 'n_store'].map((id, index) => ({
      id: `cumulative_delete_${index}`,
      name: 'delete_elements',
      args: { ids: [id] },
    })),
    '逐个删除这些节点',
    'draft',
    'summary_clipped',
    'stats'
  );
  assert.ok(confirmCumulative !== null, '多个单条 delete 应累计触发人工确认');
  assert.ok(
    confirmCumulative.description.includes('级联连线'),
    '确认描述应说明级联连线也计入影响范围'
  );

  // 拆分后的多次 layout 也应累计判断
  const confirmSplitLayout = store.checkNeedsHumanConfirmation(
    largeElements,
    [
      { id: 'split_layout_1', name: 'layout_elements', args: { mode: 'layers', targetIds: ['n_req', 'n_ctx'] } },
      { id: 'split_layout_2', name: 'layout_elements', args: { mode: 'layers', targetIds: ['n_llm', 'n_guard'] } },
    ],
    '分两次整理',
    'draft',
    'summary_clipped',
    'stats'
  );
  assert.ok(confirmSplitLayout !== null, '多次 layout 的节点并集 >=4 也应确认');

  // 5. 畸形工具参数/数组项应结构化失败，而不是抛异常
  const rBadArgs = store.executeToolCallsBatch([], [
    { id: 'bad_args', name: 'create_elements', args: null },
  ]);
  assert.equal(rBadArgs.records[0].errorCode, 'INVALID_ARGS');
  assert.equal(rBadArgs.nextElements.length, 0);

  const rBadItems = store.executeToolCallsBatch(r1.nextElements, [
    { id: 'bad_update_item', name: 'update_elements', args: { updates: [null] } },
    { id: 'bad_connection_item', name: 'connect_elements', args: { connections: [null] } },
  ]);
  assert.deepEqual(
    rBadItems.records.map((r) => r.errorCode),
    ['INVALID_ITEM', 'INVALID_ITEM']
  );
  assert.equal(rBadItems.nextElements.length, 3, '畸形数组项不应污染画布数据');

  // 6. 非法 ID / 超长文本应失败且不污染画布
  const rBadIdAndText = store.executeToolCallsBatch([], [
    {
      id: 'bad_id',
      name: 'create_elements',
      args: { elements: [{ id: 'bad id', type: 'shape', x: 10, y: 10, text: '非法 ID' }] },
    },
    {
      id: 'too_long_text',
      name: 'create_elements',
      args: {
        elements: [
          {
            id: 'ok_node',
            type: 'sticky',
            x: 10,
            y: 10,
            text: 'x'.repeat(store.MAX_TEXT_LENGTH + 1),
          },
        ],
      },
    },
  ]);
  assert.deepEqual(
    rBadIdAndText.records.map((r) => r.errorCode),
    ['INVALID_ID', 'TEXT_TOO_LONG']
  );
  assert.equal(rBadIdAndText.nextElements.length, 0);

  // 7. 人工确认检查也不能被 null args 打断
  const confirmBadArgs = store.checkNeedsHumanConfirmation(
    r1.nextElements,
    [{ id: 'bad_confirm', name: 'delete_elements', args: null }],
    '删掉',
    'draft',
    'full',
    'stats'
  );
  assert.equal(confirmBadArgs, null);

  // 8. generateId 应能避开已存在的 ID
  const existingIds = new Set([store.generateId('shape')]);
  const generated = store.generateId('shape', existingIds);
  assert.ok(!existingIds.has(generated), 'generateId 不应生成已存在的 ID');

  // 9. 环形图的 layers fallback 应至少分出两层
  const cycleBase = store.executeToolCallsBatch([], [
    {
      id: 'cycle_create',
      name: 'create_elements',
      args: {
        elements: [
          { id: 'a', type: 'shape', x: 100, y: 100, text: 'A' },
          { id: 'b', type: 'shape', x: 300, y: 100, text: 'B' },
          { id: 'c', type: 'shape', x: 500, y: 100, text: 'C' },
        ],
      },
    },
    {
      id: 'cycle_connect',
      name: 'connect_elements',
      args: {
        connections: [
          { fromId: 'a', toId: 'b' },
          { fromId: 'b', toId: 'c' },
          { fromId: 'c', toId: 'a' },
        ],
      },
    },
  ]);
  const cycleLayout = store.executeToolCallsBatch(cycleBase.nextElements, [
    {
      id: 'cycle_layout',
      name: 'layout_elements',
      args: { mode: 'layers', targetIds: ['a', 'b', 'c'], startX: 100, startY: 80 },
    },
  ]);
  assert.equal(cycleLayout.records[0].status, 'success');
  const cycleNodes = cycleLayout.nextElements.filter((el) => el.type !== 'edge');
  assert.ok(new Set(cycleNodes.map((n) => n.y)).size > 1, '环形图 fallback 应至少分成两层');

  // 10. groups 中出现 targetIds 之外的节点时应拒绝，且不能移动未选中节点
  const scopeBase = store.executeToolCallsBatch([], [
    {
      id: 'scope_create',
      name: 'create_elements',
      args: {
        elements: [
          { id: 'g1', type: 'shape', x: 100, y: 100, text: 'G1' },
          { id: 'g2', type: 'shape', x: 300, y: 100, text: 'G2' },
          { id: 'g3', type: 'shape', x: 500, y: 100, text: 'G3' },
        ],
      },
    },
  ]);
  const scopeBefore = scopeBase.nextElements.find((el) => el.id === 'g3');
  const scopeLayout = store.executeToolCallsBatch(scopeBase.nextElements, [
    {
      id: 'scope_layout',
      name: 'layout_elements',
      args: {
        mode: 'layers',
        targetIds: ['g1', 'g2'],
        groups: [['g1'], ['g2', 'g3']],
      },
    },
  ]);
  assert.equal(scopeLayout.records[0].errorCode, 'INVALID_GROUPS');
  const scopeAfter = scopeLayout.nextElements.find((el) => el.id === 'g3');
  assert.deepEqual(
    { x: scopeAfter.x, y: scopeAfter.y },
    { x: scopeBefore.x, y: scopeBefore.y },
    '未在 targetIds 中的节点不应被移动'
  );

  // 11. 多步确认重放：先 create 再 layout，确认后应能按顺序一起成功
  const replayCalls = [
    {
      id: 'replay_create',
      name: 'create_elements',
      args: {
        elements: [
          { id: 'r1', type: 'shape', x: 100, y: 100, text: 'R1' },
          { id: 'r2', type: 'shape', x: 300, y: 100, text: 'R2' },
          { id: 'r3', type: 'shape', x: 500, y: 100, text: 'R3' },
          { id: 'r4', type: 'shape', x: 700, y: 100, text: 'R4' },
        ],
      },
    },
    {
      id: 'replay_layout',
      name: 'layout_elements',
      args: {
        mode: 'layers',
        targetIds: ['r1', 'r2', 'r3', 'r4'],
        groups: [['r1', 'r2'], ['r3'], ['r4']],
      },
    },
  ];
  const replayPending = store.checkNeedsHumanConfirmation(
    [],
    replayCalls,
    '整理',
    'draft',
    'full',
    'stats'
  );
  assert.ok(replayPending !== null, '4 节点重排应触发确认');
  const replayResult = store.executeToolCallsBatch([], replayCalls);
  assert.deepEqual(
    replayResult.records.map((r) => r.status),
    ['success', 'success']
  );
  assert.equal(replayResult.nextElements.length, 4);

  // 12. Mock Agent Runtime 可在无网络条件下完成空白生成结构图与异常拦截测试
  const mock = new runtimeMod.MockAgentRuntime();
  const mockGen = await mock.runTurn({
    userPrompt: '从空白生成一张三层架构流程图',
    elements: [],
    selectedIds: [],
    historyMessages: [],
    config: { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' },
  });
  assert.ok(mockGen.nextElements.length >= 6, 'Mock 应能从空白生成节点与连线');

  // 同一张画布重复生成会触发 DUPLICATE_ID，Mock 不能继续回复“已生成”
  const mockDup = await mock.runTurn({
    userPrompt: '从空白生成一张三层架构流程图',
    elements: mockGen.nextElements,
    selectedIds: [],
    historyMessages: [],
    config: { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' },
  });
  assert.ok(mockDup.reply.includes('未能完成改写'), 'Mock 工具失败时不能假成功');
  assert.ok(mockDup.toolRecords.every((rec) => rec.status === 'error'));
  assert.equal(mockDup.nextElements.length, mockGen.nextElements.length);

  const mockErr = await mock.runTurn({
    userPrompt: '测试拦截：用非法坐标创建',
    elements: r1.nextElements,
    selectedIds: [],
    historyMessages: [],
    config: { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' },
  });
  assert.equal(mockErr.nextElements.length, 3);
  assert.ok(mockErr.toolRecords.every((rec) => rec.status === 'error'));

  console.log('ALL_TESTS_PASSED: 14 core test suites succeeded (with Mock failure regression).');
}

try {
  await runTests();
} finally {
  fs.rmSync(cacheDir, { recursive: true, force: true });
}
