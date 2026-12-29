import type { Ability } from './discovery.js';
import type { RunContext } from '@haharness/hacore';

// 同一组字段生成模型描述和本地校验。当前只开放扁平对象。
type Field = ({ type: 'string'; maxLength: number; allowEmpty?: boolean } | { type: 'integer'; minimum: number; maximum: number }) &
  { optional?: boolean; description?: string };
type Fields = Record<string, Field>;
type Value<F> = F extends { type: 'string' } ? string : number;
type Input<F extends Fields> = {
  [K in keyof F as F[K] extends { optional: true } ? never : K]: Value<F[K]>
} & {
  [K in keyof F as F[K] extends { optional: true } ? K : never]?: Value<F[K]>
};
/** 仅用于可直接展示的业务提示。其他异常统一脱敏。 */
export class ToolError extends Error {}
export interface ToolInfo extends Omit<Ability, 'network' | 'tools'> {
  /** 仅用于本地用途匹配。 */
  readonly terms?: readonly string[];
  readonly effects: { readonly network: boolean; readonly writes: boolean; readonly independent?: boolean };
}
export interface ToolContext {
  readonly core: RunContext;
  readonly signal: AbortSignal;
  waiting?: (active: boolean) => void;
  beforeStart?: (signal: AbortSignal) => Promise<void>;
}
export interface ToolOutput {
  data: unknown;
  summary: string;
  /** 仅供宿主展示和溯源，不发送给模型。 */
  sources?: readonly { kind: string; id: string; title?: string; scope?: string; updated?: number }[];
  totalTokens?: number;
}
export type ToolResult = ({ status: 'success' } & ToolOutput) |
  { status: 'denied' | 'invalid' | 'failed' | 'unavailable'; summary: string };
export type ToolEvent = { callId?: string; id: string; title: string; phase: 'requested' | 'approval' | 'started' | 'completed' | 'failed' | 'cancelled'; result?: ToolResult };
export type ToolPolicy = (tool: ToolInfo, args?: Readonly<Record<string, unknown>>) => boolean | 'allow' | 'ask' | 'deny';
export interface Tool extends ToolInfo {
  readonly parameters: Readonly<Record<string, unknown>>;
  valid(input: Record<string, unknown>): boolean;
  execute(input: Record<string, unknown>, context: ToolContext): ToolOutput | Promise<ToolOutput>;
}

export function defineTool<const F extends Fields>(spec: ToolInfo & {
  fields: F;
  execute(input: Input<F>, context: ToolContext): ToolOutput | Promise<ToolOutput>;
}): Tool {
  const { fields, execute, ...info } = spec;
  if (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(info.id) || info.id.length > 120 ||
      !info.title.trim() || !info.description.trim()) throw new TypeError('无效工具定义');
  const entries = Object.entries(fields).map(([key, field]) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || (field.type === 'string'
      ? !Number.isSafeInteger(field.maxLength) || field.maxLength < 1
      : !Number.isSafeInteger(field.minimum) || !Number.isSafeInteger(field.maximum) ||
        field.minimum > field.maximum)) throw new TypeError('无效工具字段');
    return [key, Object.freeze({ ...field })] as const;
  });
  const properties = Object.freeze(Object.fromEntries(entries.map(([key, field]) => {
    const schema = { ...field } as Record<string, unknown>;
    delete schema.optional;
    delete schema.allowEmpty;
    return [key, Object.freeze(schema)];
  })));
  const required = Object.freeze(entries.filter(([, f]) => !f.optional).map(([key]) => key));
  return Object.freeze({
    ...info, effects: Object.freeze({ ...info.effects }),
    ...(info.terms && { terms: Object.freeze([...info.terms]) }),
    parameters: Object.freeze({ type: 'object', properties, required, additionalProperties: false }),
    valid(input: Record<string, unknown>) {
      return Object.keys(input).every((key) => Object.hasOwn(properties, key)) && entries.every(([key, field]) => {
        if (!Object.hasOwn(input, key)) return !!field.optional;
        const v = input[key];
        return field.type === 'string'
          ? typeof v === 'string' && (field.allowEmpty || !!v.trim()) && v.length <= field.maxLength
          : typeof v === 'number' && Number.isSafeInteger(v) && v >= field.minimum && v <= field.maximum;
      });
    },
    execute: (input: Record<string, unknown>, context: ToolContext) => execute(input as Input<F>, context),
  });
}

export type Toolset = readonly Tool[];
export function toolset(...groups: (Tool | Toolset)[]): Toolset {
  const list = groups.flat();
  if (new Set(list.map((t) => t.id)).size !== list.length) throw new TypeError('工具标识重复');
  return Object.freeze(list);
}

/** 普通工具复用已有定义作为发现来源，只有明确选择的该操作可获权。 */
export function toolSource(read: () => Toolset) {
  return () => read().map(({id,title,description,icon,mentionable,requestable,available,targets,effects}) => ({
    id,title,description,network:effects.network,tools:[id],
    ...(icon && {icon}), ...(mentionable && {mentionable}), ...(requestable && {requestable}),
    ...(available !== undefined && {available}), ...(targets && {targets}),
  }));
}

export function createCatalog(tools: Toolset, policy: ToolPolicy, options: {
  dynamic?: boolean;
  approve?: (tool: ToolInfo, input: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<boolean>;
  timeoutMs?: number;
} = {}) {
  const visible = (t: Tool) => t.available !== false && [true, 'allow', 'ask'].includes(policy(t));
  const available = toolset(tools).filter(t => options.dynamic || visible(t));
  const byId = new Map(available.map((tool) => [tool.id, tool]));
  const describe = ({ id, title, description, parameters, effects }: Tool) =>
    ({ id, title, description, parameters, effects, group: id.split('.')[0]! });
  function get(id: string) {
    const tool = byId.get(id);
    return tool && visible(tool) ? describe(tool) : undefined;
  }
  return {
    has: (id: string) => !!get(id),
    get,
    list: (group?: string) => available
      .filter((t) => (!group || t.id.startsWith(group + '.')) && visible(t)).map(describe),
    independent(id: string, args: unknown) {
      const tool = byId.get(id);
      if (!tool?.effects.independent || tool.effects.writes || !visible(tool) ||
          !args || typeof args !== 'object' || Array.isArray(args) || !tool.valid(args as Record<string, unknown>)) return false;
      const decision = policy(tool, args as Record<string, unknown>);
      return decision === true || decision === 'allow';
    },
    async execute(id: string, args: unknown, context: ToolContext,
      report?: (event: ToolEvent) => void): Promise<ToolResult> {
      const tool = byId.get(id);
      const title = tool?.title ?? '未知工具';
      const finish = (result: ToolResult) => {
        report?.({ id, title, phase: result.status === 'success' ? 'completed' : 'failed', result });
        return result;
      };
      context.signal.throwIfAborted();
      report?.({ id, title, phase: 'requested' });
      if (!tool) return finish({ status: 'unavailable', summary: '本轮没有此工具' });
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          !tool.valid(args as Record<string, unknown>)) {
        return finish({ status: 'invalid', summary: '参数与工具定义不符' });
      }
      const input = Object.freeze({ ...args });
      if (!visible(tool)) return finish({ status: 'denied', summary: '当前权限不允许此操作' });
      const denied = () => finish({ status: 'denied', summary: '当前权限不允许此操作' });
      const timed = () => AbortSignal.any([context.signal, AbortSignal.timeout(options.timeoutMs ?? 65_000)]);
      let signal = context.waiting ? context.signal : timed();
      try {
        const decision = policy(tool, input);
        if (decision !== true && decision !== 'allow' && decision !== 'ask') return denied();
        if (decision === 'ask') {
          report?.({ id, title, phase: 'approval' });
          if (!options.approve) return denied();
          context.waiting?.(true);
          let accepted;
          try { accepted = await cancellable(options.approve(tool, input, signal), signal); }
          finally { context.waiting?.(false); }
          if (!accepted)
            return finish({ status: 'denied', summary: '用户未确认本次操作，未执行。请勿再次请求' });
          if (context.beforeStart) await cancellable(context.beforeStart(signal), signal);
          const current = policy(tool, input);
          if (!visible(tool) || (current !== true && current !== 'allow' && current !== 'ask')) return denied();
        }
        if (context.waiting) signal = timed();
        report?.({ id, title, phase: 'started' });
        signal.throwIfAborted();
        const output = await cancellable(Promise.resolve(tool.execute(input, { core: context.core, signal })), signal);
        signal.throwIfAborted();
        return finish({ ...output, status: 'success' });
      } catch (error) {
        if (context.signal.aborted) {
          report?.({ id, title, phase: 'cancelled' });
          context.signal.throwIfAborted();
        }
        return finish({ status: 'failed', summary: signal.aborted ? '工具执行超时' :
          error instanceof ToolError ? error.message : '工具执行失败' });
      }
    },
  };
}
function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export type ToolCatalog = ReturnType<typeof createCatalog>;
