import { defineTool } from '@haharness/ability';
defineTool({
  id: 'test.count', title: '类型', description: '验证字段类型',
  effects: { network: false, writes: false },
  fields: { n: { type: 'integer', minimum: 1, maximum: 5 }, s: { type: 'string', maxLength: 16 } },
  execute(args) {
    // @ts-expect-error 范围整数不是字符串
    args.n.trim();
    // @ts-expect-error 未声明的字段不可读
    void args.other;
    return { data: args.s.slice(0, args.n), summary: '完成' };
  },
});
