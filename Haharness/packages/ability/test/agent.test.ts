import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHacore, assemble } from '@haharness/hacore';
import { createFinder, guidePoint, matchCandidates, type Candidate } from '@haharness/ability';

test('按公开用途匹配，泛词、来源名与内部 ID 无权重，固定排名且最多返回三项', () => {
  const cards: Candidate[] = Array.from({ length: 10 }, (_, i) => ({
    id: 'internal.' + i, title: '会展入场通道', description: '本地查询业务编号', terms: ['gate', '入口'], mode: 'ready',
  }));
  const expected = ['internal.0', 'internal.1', 'internal.2'];
  for (const query of ['展会入口', '入场通道', 'ＧＡＴＥ']) {
    const hits = matchCandidates([...cards].reverse(), query);
    assert.deepEqual(hits.map(hit => hit.id), expected);
    assert.ok(!('terms' in hits[0]!));
  }
  for (const query of ['internal', '本地 查询 编号', '完全无关', ' ']) assert.deepEqual(matchCandidates(cards, query), []);
});

test('仅缓存六个最近命中的可执行定义，说明与申请不占名额，重置后全部清空', async () => {
  const ids = Array.from({ length: 9 }, (_, i) => 'demo.name' + i);
  let rows: Candidate[] = [];
  const search = createFinder(() => rows, new Set(ids));
  const ctx = { core: createHacore(), signal: new AbortController().signal };
  for (const [i, id] of ids.entries()) {
    rows = [{ id, title: '入口', description: '公开信息', mode: i < 7 ? 'ready' : i === 7 ? 'ask' : 'info' }];
    await search.tool.execute({ query: '入口' }, ctx);
  }
  assert.deepEqual(ids.filter(search.loaded), ids.slice(1, 7));
  search.clear();
  assert.deepEqual(ids.filter(search.loaded), []);
});

test('说明捕获词表快照，查询不调用状态函数', () => {
  const terms = ['会展'];
  let checks = 0;
  const runtime = assemble([{ id: 'notice', install({ offer }) {
    offer(guidePoint, 'note', { title: '入口', description: '操作说明', terms, available() { checks++; return true; } });
  } }]);
  terms.push('其他');
  assert.deepEqual(runtime.all(guidePoint)[0]?.value.terms, ['会展']);
  assert.equal(checks, 0);
});
