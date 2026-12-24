import type { LoopInput } from '@haharness/loop';
import type { ModelMessage } from '@haharness/model';

// @ts-expect-error 工具回传必须有配对的调用标识
const orphan: ModelMessage = { role: 'tool', content: '没有来源' };
// @ts-expect-error 运行必须具有可取消信号和本轮目录
const incomplete: LoopInput = { messages: [] };
void [orphan, incomplete];
