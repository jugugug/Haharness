import type { Message } from './protocol.js';

// 仅摘录用户原话，不能把助手的推测、工具输出或已撤回的记忆固化为用户决定。
function extract(content: string) {
  const sentences = content.split(/(?<=[。！？；\n]|[.!?] )/u).map((s) => s.trim()).filter(Boolean);
  const chosen = new Set<number>();
  const pick = (pattern: RegExp) => {
    const i = sentences.findLastIndex((s) => pattern.test(s));
    if (i >= 0) chosen.add(i);
  };
  pick(/决定|确认|选择|改为|只做|必须|不要|限制|约束|only|decided|must/i);
  pick(/因为|原因|为了|以免|所以|because/i);
  pick(/待办|接下来|还没|尚未|未完成|下一步|todo|pending/i);
  chosen.add(0);
  return [...chosen].sort((a, b) => a - b).map((i) => {
    const s = sentences[i] ?? '';
    return s.length <= 128 ? s : s.slice(0, 125) + '…';
  }).join(' ');
}

export class Extracts {
  private entries = new Map<string, { updated: number; text: string }>();
  clear() { this.entries.clear(); }

  read(source: Message) {
    const entry = this.entries.get(source.id);
    if (entry?.updated === source.updated) return entry.text;
    const text = extract(source.content);
    if (this.entries.size >= 512) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(source.id, { updated: source.updated, text });
    return text;
  }
}
