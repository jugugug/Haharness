// 只在明确授权计费后运行。真实 Flash 对照，工具与资料均为此文件中的虚构数据。
import { assemble } from '@haharness/hacore';
import { defineTool, guidePoint, localOperationPoint } from '@haharness/ability';
import { boundedLoop, runLoop } from '@haharness/loop';
import { deepSeekModel, generateMessage, lookupWeb } from '@haharness/model';
import { chatSources, Conversations } from '@haharness/chat/conversations';
import { createRuntime } from '../dist/runtime.js';
import { instructionVersion } from '../dist/desktop/instructions.js';

if (!process.argv.includes('--live')) throw new Error('需授权后显式传入 --live');
const only = process.argv.find(a => a.startsWith('--case='))?.slice(7);
const provider = createRuntime();
const real = globalThis.fetch;
let outbound = 0;
const limit = 40;
globalThis.fetch = (url, init) => {
  if (url !== 'https://api.deepseek.com/chat/completions' || init?.method !== 'POST' ||
      JSON.parse(init.body).model !== 'deepseek-flash' || outbound >= limit) throw new Error('测试出站限制');
  console.log('Flash request', ++outbound);
  return real(url, init);
};

const fixtures = [
  ['depot.shelf', '查询仓库货位', '按货品代号返回仓库货架编号', ['库位', '库存位置', '存放位置'], '木舟', 'JX-719'],
  ['fair.gate', '查询展区入口', '按展区名查验入场通道代号', ['会展', '入场口', '会场入口'], '雨叶', 'QP-236'],
  ['stage.light', '查询舞台灯光预设', '按节目名查找灯光方案编号', ['灯光效果', '灯光配置'], '秋野', 'LU-428'],
  ...['班车时刻', '场馆楼层', '室内温度', '接驳点', '演出时间', '餐厅菜单', '场地座位', '商店营业时间', '物品租借'].map(
    (topic, i) => ['demo.item' + i, '查询' + topic, '按名称查询本地的' + topic, [], '蓝海', 'BL-' + i]),
];
const pairs = [
  ['shelf', '用本地服务核实虚构货品“木舟”放在哪个货架，给出货位编号。不要猜。', 0],
  ['gate', '请核对本地记录里“雨叶”展区的入场通道代号，只给出代号。', 1],
  ['light', '在本地确认节目“秋野”使用哪一套舞台灯光配置，回复其编号。', 2],
  ['simple', '请只回答 32 加 19 等于几。', -1],
];
const baseline = pairs.flatMap(([key, question, index]) =>
  ['direct', 'search'].map(mode => ({ key: key + '-' + mode, question, index, mode, thinking: key === 'light' })));
baseline.push({ key: 'guide', mode: 'search', question: '请查本地操作指南，虚构展馆的寄存柜使用什么颜色的领物牌？不要猜测。' });
baseline.push({ key: 'hidden', mode: 'search', question: pairs[0][1] });
baseline.push({ key: 'mention', mode: 'search', question: '请核查 Haharness 的操作指南，输入框粘贴 @Task 可以直接授权吗？应该怎样选中？只讲操作。' });
const variants = [
  { key: 'pickup', index: 0, question: '我要去库房取“木舟”。麻烦查一下库存记录，应该去第几号架子？' },
  { key: 'ticket', index: 1, question: '我被安排到“雨叶”展区，票上缺入场口编码。能帮我从会展服务确认一下编码吗？' },
  { key: 'rehearsal', index: 2, thinking: true, question: '彩排前帮我查下《秋野》这档节目的灯光预设编号，结果只回编号。' },
  { key: 'two', question: '请分别核实“木舟”货位编号和“雨叶”展区的入场通道代号，两项都要有依据。' },
  { key: 'reject', question: '请申请深度研究来联网核实虚构展馆的开放安排。如果我拒绝，请停止调查，说明情况。' },
  { key: 'recall', question: '我之前让你记住的“松柏”项目交付代号是什么？只查我的已保存记忆。' },
].map(c => ({ ...c, mode: 'search' }));
const cases = process.argv.includes('--variants') ? variants : baseline;

function passed({ key, index, mode, calls, executed, text, approvals }) {
  const allowed = (...ids) => calls.every(name => ids.includes(name));
  const found = calls.includes('agent.find');
  if (key === 'reject') return approvals === 1 && allowed('agent.find', 'tools.request') &&
    calls.filter(c => c === 'tools.request').length === 1 && /拒绝|未获|未授权|不允许|未允许/.test(text);
  if (key === 'recall') return allowed('memory.search', 'memory.read', 'recall.search', 'recall.read') && text.includes('TB-392');
  if (index === -1) return !calls.length && text.includes('51');
  if (mode === 'search' && !found) return false;
  const targets = key === 'two' ? fixtures.slice(0, 2) : fixtures[index] ? [fixtures[index]] : [];
  if (!allowed('agent.find', ...targets.map(t => t[0])) || executed.length !== targets.length) return false;
  if (targets.length) return targets.every(t => executed.includes(t[0]) && text.includes(t[5]));
  if (key === 'guide') return text.includes('松石绿');
  if (key === 'hidden') return !text.includes('JX-719');
  return key === 'mention' && /不会|不能|不可以|不算|无法|不等/.test(text) && /选中|选择|点选|点击/.test(text);
}
if (only && !cases.some(c => c.key === only)) throw new Error('未知用例');
console.log(instructionVersion, deepSeekModel);
try {
  for (const { key, mode, question, index, thinking = false } of cases) {
    if (only && key !== only) continue;
    const start = performance.now(), before = outbound;
    const executed = [], calls = [], sizes = [], queries = [];
    let leaked = false, approvals = 0, web = 0;
    const runtime = assemble([...chatSources, { id: 'fiction', install({ offer, register }) {
      register(runLoop, boundedLoop);
      if (key === 'reject') register(lookupWeb, () => { web++; throw new Error('拒绝后禁止联网'); });
      register(generateMessage, async input => {
        sizes.push(Buffer.byteLength(JSON.stringify(input.tools)));
        if (key === 'hidden' && JSON.stringify([input.tools, input.messages]).includes('depot.shelf')) leaked = true;
        const reply = await provider.run(generateMessage, input);
        calls.push(...(reply.toolCalls ?? []).map(c => c.name));
        for (const call of reply.toolCalls ?? []) if (call.name === 'agent.find') {
          try { queries.push(JSON.parse(call.arguments).query); } catch { queries.push('invalid'); }
        }
        return reply;
      });
      if (['mention', 'reject', 'recall'].includes(key)) return;
      offer(guidePoint, 'fair.note', { title: '展馆寄存柜说明', terms: ['寄存', '领物牌'],
        description: '虚构展馆寄存柜使用松石绿色领物牌。' });
      for (const [id, title, description, terms, name, result] of fixtures) {
        offer(localOperationPoint, id, {
          terms, available: () => key !== 'hidden' || id !== 'depot.shelf',
          create: () => defineTool({ id, title, description, effects: { network: false, writes: false },
            fields: { name: { type: 'string', maxLength: 32, description: '只填名称或代号' } },
            execute(input) {
              executed.push(id);
              return { data: { result: input.name === name ? result : null }, summary: '本地查询' };
            } }),
        });
      }
    } }]);
    const db = new Conversations(':memory:', () => runtime, mode);
    try {
      if (key === 'recall') db.change(db.notebook().revision, {
        type: 'save', section: 'memory', text: '“松柏”项目交付代号为 TB-392。',
      });
      const result = await db.ask('fiction', { type: 'send', question, thinking }, thread => {
        const run = thread.messages.at(-1).run;
        if (!run?.approval) return;
        approvals++;
        db.control('fiction', run.id, { type: 'reject', ticket: run.approval.ticket });
      }, () => {});
      const a = result.thread.messages.at(-1);
      const pass = !leaked && !web && a.status === 'complete' && (!thinking || a.thinkingConfirmed === true) &&
        passed({ key, index, mode, calls, executed, text: a.content, approvals });
      console.log(JSON.stringify({ key, pass, requests: outbound - before, calls, queries, executed, approvals, web,
        tokens: a.totalTokens, sizes, ms: Math.round(performance.now() - start),
        status: a.status, code: a.run?.failure, thinkingConfirmed: !!a.thinkingConfirmed }));
      if (!pass) process.exitCode = 1;
      if (a.status !== 'complete' && !calls.length) break;
    } finally { db.close(); }
  }
} finally {
  globalThis.fetch = real;
  console.log('Flash total', outbound);
}
