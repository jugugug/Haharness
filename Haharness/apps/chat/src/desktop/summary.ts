import type { Message } from './protocol.js';

// 仅摘录用户原话，不能把助手的推测、工具输出或已撤回的记忆固化为用户决定。
function extract(content: string) {
  const sentences = content.split(/(?<=[。！？；\n]|[.!?] )/u).map((s) => s.trim()).filter(Boolean);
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
