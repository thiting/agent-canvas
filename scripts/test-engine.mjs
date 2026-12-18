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

  // 2. 坐标非法、文本为空、ID 重复时工具应失败且不写坏画布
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

  // 5. Mock Agent Runtime 可在无网络条件下完成空白生成结构图与异常拦截测试
  const mock = new runtimeMod.MockAgentRuntime();
  const mockGen = await mock.runTurn({
    userPrompt: '从空白生成一张三层架构流程图',
    elements: [],
    selectedIds: [],
    historyMessages: [],
    config: { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' },
  });
  assert.ok(mockGen.nextElements.length >= 6, 'Mock 应能从空白生成节点与连线');

  const mockErr = await mock.runTurn({
    userPrompt: '测试拦截：用非法坐标创建',
    elements: r1.nextElements,
    selectedIds: [],
    historyMessages: [],
    config: { provider: 'mock', apiKey: '', baseUrl: '', model: 'mock' },
  });
  assert.equal(mockErr.nextElements.length, 3);
  assert.ok(mockErr.toolRecords.every((rec) => rec.status === 'error'));

 
  // 6. duplicate_elements 复制工具与越界拦截测试
  const dupOk = store.executeToolCallsBatch(r1.nextElements, [
    { id: 'dup_1', name: 'duplicate_elements', args: { ids: ['a'], offsetX: 220, offsetY: 40 } },
  ]);
  assert.equal(dupOk.anySuccess, true, '正常复制应执行成功');
  assert.equal(dupOk.nextElements.length, 4, '复制 1 个节点后总元素应从 3 变成 4');

  const dupBad = store.executeToolCallsBatch(r1.nextElements, [
    { id: 'dup_2', name: 'duplicate_elements', args: { ids: ['a'], offsetX: 9999 } },
  ]);
  assert.equal(dupBad.anySuccess, false, '超出范围的偏移应被拦截');
  assert.equal(dupBad.records[0].errorCode, 'INVALID_COORDS');
  assert.equal(dupBad.nextElements.length, 3, '失败时原画布长度应保持 3 不变');
  const dupTOOMANY = store.executeToolCallsBatch(r1.nextElements, [
    { id: 'dup_3', name: 'duplicate_elements', args: { ids: Array(21).fill('a') } },
  ]);
  assert.equal(dupTOOMANY.anySuccess, false);
  assert.equal(dupTOOMANY.records[0].errorCode, 'TOO_MANY_ITEMS'); 
  console.log('ALL_TESTS_PASSED: 6 core test suites succeeded.');
}

try {
  await runTests();
} finally {
  fs.rmSync(cacheDir, { recursive: true, force: true });
}
