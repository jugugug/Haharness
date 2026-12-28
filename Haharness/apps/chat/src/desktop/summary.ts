import type { Message } from './protocol.js';

const optionLinePattern = /^(?:[-*•]\s+|\d+[.、)）]\s*|[一二三四五六七八九十]+[、.．]\s*|#{1,4}\s+|(?:方案|选项|步骤|建议|路线|版本|计划)\s*[一二三四五六七八九十\dA-Za-z])/u;

export function hasStructuredOptions(content: string): boolean {
  const lines = content.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines.filter((line) => optionLinePattern.test(line)).length >= 2;
}

// 仅摘录用户原话，不能把助手的推测、工具输出或已撤回的记忆固化为用户决定。
function extract(content: string) {
  const trimmed = content.trim();
  if (trimmed.length <= 90) return trimmed;
  const sentences = trimmed.split(/(?<=[。！？；\n]|[.!?] )/u).map((s) => s.trim()).filter(Boolean);
  const chosen = new Set<number>();
  const pick = (pattern: RegExp) => {
    const i = sentences.findLastIndex((s) => pattern.test(s));
    if (i >= 0) chosen.add(i);
  };
  pick(/决定|确认|选择|就按|按第|选第|定下|改用|改成|最终|取代|作废|取消|改为|只做|必须|不要|限制|约束|only|decided|must/i);
  pick(/因为|原因|为了|以免|所以|because/i);
  pick(/待办|接下来|还没|尚未|未完成|下一步|todo|pending/i);
  chosen.add(0);
  return [...chosen].sort((a, b) => a - b).map((i) => {
    const s = sentences[i] ?? '';
    if (s.length <= 180) return s;
    // 长句末尾常有改变前文结论的决定，保留标记附近的连续原话。
    const marker = [...s.matchAll(/决定|最终|改为|改成|就按|作废|因为|待办|下一步|必须|确认|选择|instead|decided|todo/gi)].at(-1);
    const start = Math.max(0, (marker?.index ?? 0) - 32);
    return (start ? '…' : '') + s.slice(start, start + 178) + (start + 178 < s.length ? '…' : '');
  }).join(' ');
}

// 提取被省略轮次中助手回复的简短结构要点（仅作非权威背景参考，用于承接“方案一/方案二”等指代）。
function extractAssistant(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return '';
  const lines = trimmed.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (trimmed.length <= 240) return lines.join(' / ');
  const structured = lines.filter((line) => optionLinePattern.test(line));
  if (structured.length >= 2) {
    return structured.slice(0, 4).map((line) => (line.length <= 85 ? line : line.slice(0, 84) + '…')).join(' | ');
  }
  const first = lines[0] ?? '';
  const last = lines.length > 1 ? lines.at(-1)! : '';
  const head = first.length <= 150 ? first : first.slice(0, 149) + '…';
  if (!last || last === first) return head;
  const tail = last.length <= 90 ? last : last.slice(0, 89) + '…';
  return head + ' … ' + tail;
}

export class Extracts {
  private entries = new Map<string, { updated: number; text: string }>();
  private replies = new Map<string, { updated: number; text: string; structured: boolean }>();
  clear() {
    this.entries.clear();
    this.replies.clear();
  }

  read(source: Message) {
    const entry = this.entries.get(source.id);
    if (entry?.updated === source.updated) return entry.text;
    const text = extract(source.content);
    if (this.entries.size >= 512) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(source.id, { updated: source.updated, text });
    return text;
  }

  readAssistant(reply: Message) {
    const entry = this.replies.get(reply.id);
    if (entry?.updated === reply.updated) return entry;
    const text = extractAssistant(reply.content);
    const structured = hasStructuredOptions(reply.content);
    if (this.replies.size >= 512) this.replies.delete(this.replies.keys().next().value!);
    const next = { updated: reply.updated, text, structured };
    this.replies.set(reply.id, next);
    return next;
  }
}
