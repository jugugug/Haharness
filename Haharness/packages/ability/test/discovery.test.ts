import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCatalog, createDiscovery, defineTool, mentionChoices, resolveMentions, taskGrants, toolSource,
  type Ability, type Toolset } from '@haharness/ability';

const skill:Ability={id:'skill.review',title:'校对',description:'检查用字',mentionable:true};
const ref={id:skill.id,offset:2};

test('只查现有管理器，新增、隐藏、撤下立即生效，发现时不执行操作',()=>{
  let tools:Toolset=[];
  let skills:Ability[]=[];
  const directory=createDiscovery(toolSource(()=>tools),()=>skills);
  assert.deepEqual(mentionChoices(directory),[]);
  let executions=0;
  const sample=defineTool({
    id:'demo.lookup',title:'查词',description:'查公开词典',mentionable:true,requestable:true,
    effects:{network:true,writes:false},fields:{},
    execute(){executions++;return {summary:'结果',data:1};},
  });
  tools=[sample];
  skills=[skill];
  assert.equal(directory.discover().length,2);
  assert.deepEqual(mentionChoices(directory,'查词'),[{id:sample.id,title:sample.title,
    description:sample.description,network:true,icon:'puzzle'}]);
  assert.equal(mentionChoices(directory,'SKILL')[0]?.title,skill.title);
  const grants=taskGrants(directory.discover(),[sample.id]);
  assert.ok(grants.permits('demo.lookup'));
  assert.ok(!grants.canAsk(skill.id));
  assert.equal(executions,0);
  skills=[{...skill,mentionable:false}];
  assert.equal(directory.discover().length,2);
  assert.equal(mentionChoices(directory).length,1);
  assert.throws(()=>resolveMentions(directory,'请用@校对',[ref]),/重新选择/);
  assert.ok(!createCatalog([{...sample,available:false}],()=>true,{dynamic:true}).has(sample.id));
  tools=[];
  assert.deepEqual(mentionChoices(directory),[]);
  assert.equal(directory.resolve(sample.id),undefined);
});

test('可发现、可提及、可申请与实际授权相互独立',()=>{
  const inactive={...skill,requestable:true,available:false};
  const hidden={...skill,id:'demo.other',requestable:true,mentionable:false};
  const directory=createDiscovery(()=>[inactive,hidden]);
  assert.equal(directory.discover().length,2);
  assert.deepEqual(mentionChoices(directory),[]);
  assert.equal(directory.resolve(skill.id),undefined);
  const grants=taskGrants(directory.discover(),[]);
  assert.equal(grants.canAsk(inactive.id),false);
  assert.throws(()=>taskGrants([inactive],[inactive.id]),/无效/);
  assert.equal(grants.canAsk(hidden.id),true);
  assert.equal(grants.has(hidden.id),false);
  assert.throws(()=>createDiscovery(()=>[skill,skill]).discover(),/重复/);
});

test('有查询才找子项，发送按不透明引用复查，子项不会授权父级操作',()=>{
  let searches=0, removed=false;
  const entry={key:'A76',title:'示例蓝',description:'配色示例'};
  const parent:Ability={...skill,id:'styles',title:'样式',tools:['styles.all'],targets:{
    search(q,limit){ searches++;assert.equal(q,'蓝');assert.equal(limit,20);return [entry]; },
    resolve(key){return !removed && key===entry.key?entry:undefined;},
  }};
  const directory=createDiscovery(()=>[parent]);
  assert.equal(mentionChoices(directory).length,1);
  assert.equal(searches,0);
  const id=mentionChoices(directory,'蓝')[0]!.id;
  assert.equal(id,'styles/A76');
  assert.equal(searches,1);
  const text='使用@示例蓝';
  const input=[{id,offset:2}];
  const result=resolveMentions(directory,text,input);
  assert.deepEqual(result.mentions,input);
  assert.equal(result.choices[0]?.title,entry.title);
  const grants=taskGrants([parent,directory.resolve(id)!],[id]);
  assert.ok(grants.has(id)&&!grants.has(parent.id)&&!grants.permits('styles.all'));
  assert.equal(directory.resolve(id+'/x'),undefined);
  removed=true;
  assert.throws(()=>resolveMentions(directory,text,input),/重新选择/);
});

test('只接受按正文顺序选中的项，复制文本和名称变化不生成授权',()=>{
  let items=[skill,{...skill,id:'other',title:'排版'}];
  const directory=createDiscovery(()=>items);
  const text='🌸@校对@排版';
  const second={id:'other',offset:5};
  assert.deepEqual(resolveMentions(directory,text).mentions,[]);
  assert.deepEqual(resolveMentions(directory,text,[ref,second]).mentions,[ref,second]);
  for(const input of [[second,ref],[ref,ref],[{...ref,offset:1}],[{...ref,id:'ghost'}]])
    assert.throws(()=>resolveMentions(directory,text,input),/重新选择/);
  items=[{...skill,title:'改名'}];
  assert.throws(()=>resolveMentions(directory,text,[ref]),/重新选择/);
});

test('授权和未完成的申请不会随来源替换而扩大，撤下后失效',()=>{
  const tools=['demo.read'];
  const item={...skill,requestable:true,tools};
  let list=[item];
  const directory=createDiscovery(()=>list);
  const selected=taskGrants(list,[item.id],directory);
  const pending=taskGrants(list,[],directory);
  assert.ok(selected.permits('demo.read') && pending.canAsk(item.id));
  tools.push('demo.write');
  assert.ok(!selected.permits('demo.write') && !selected.has(item.id));
  assert.throws(()=>pending.decide(item.id,true),/失效/);
  list=[];
  assert.equal(selected.permits('demo.read'),false);
  assert.throws(()=>taskGrants([{...skill,mentionable:false}],[skill.id]),/无效/);
});

test('运行中用户明确选中可动态授予新能力，保留拒绝记录且不覆写已变更的既有授权', () => {
  const researchTools = ['web.search', 'research.record'];
  const research: Ability = {
    id: 'deep_research', title: '深度研究', description: '深入研究',
    mentionable: true, requestable: true, network: true, tools: researchTools,
  };
  const task: Ability = {
    id: 'manage.task', title: 'Task', description: '任务清单',
    mentionable: true, requestable: false, network: false, tools: ['task.manage'],
  };
  let list: Ability[] = [research, task];
  const directory = createDiscovery(() => list);
  const grants = taskGrants([research], [], directory);

  // 模型申请被拒绝后，模型不能再申请
  grants.decide(research.id, false);
  assert.equal(grants.canAsk(research.id), false);
  assert.equal(grants.has(research.id), false);

  // 运行中用户主动选中 @Task（原本不在 entries 中）与 @深度研究（此前被拒绝过）
  grants.grant(task);
  assert.ok(grants.has(task.id) && grants.permits('task.manage'));
  grants.grant(research);
  assert.ok(grants.has(research.id) && grants.permits('web.search'));
  assert.equal(grants.canAsk(research.id), false);

  // 来源权限变更后，既有授权立即失效，且不能借 grant 静默覆写扩权
  researchTools.push('admin.wipe');
  assert.equal(grants.has(research.id), false);
  assert.equal(grants.permits('admin.wipe'), false);
  assert.throws(() => grants.grant(directory.resolve(research.id)!), /权限已变化/);

  // 不可提及项无法通过 grant 授予
  list = [{ ...task, mentionable: false }];
  assert.throws(() => grants.grant(list[0]!), /无效/);
});
