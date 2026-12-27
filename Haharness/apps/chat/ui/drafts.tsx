import { useEffect, useState } from 'react';
import { FileText, Quote, X } from 'lucide-react';
import type { DeepSeekModelId, Material, Segment, Choice, Mention, ReasoningEffort } from '../src/desktop/protocol.js';

export interface Part extends Material {
  key: string;
  issue?: string;
  segments?: Segment[];
  selected?: number[];
}
export type DraftMention = Mention & { choice: Choice };
export interface Draft {
  mentions?: DraftMention[];
  once?: boolean;
  skipFiles?: boolean;
  assistVision?: boolean;
  text: string;
  parts: Part[];
  model?: DeepSeekModelId;
  thinking?: boolean;
  thinkingEffort?: ReasoningEffort;
}

export const defaultModelId: DeepSeekModelId = 'deepseek-flash';
export const emptyDraft: Draft = { text: '', parts: [] };

export function draftModel(draft: Draft): DeepSeekModelId {
  return draft.model === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : defaultModelId;
}

export function draftEffort(draft: Draft): ReasoningEffort {
  if (draft.thinkingEffort === 'off' || draft.thinkingEffort === 'low' ||
      draft.thinkingEffort === 'high' || draft.thinkingEffort === 'max') {
    return draft.thinkingEffort;
  }
  return draft.thinking ? 'high' : 'off';
}

const storageKey = 'haharness.drafts.v1';

export function useDrafts() {
  const [drafts, set] = useState<Record<string, Draft>>(() => {
    try {
      const saved: Record<string, Draft> = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      for (const draft of Object.values(saved)) delete draft.mentions;
      return saved;
    }
    catch { return {}; }
  });
  const [storageError, failed] = useState(false);
  useEffect(() => {
    try {
      // 只有文字、选中的对话引用和会话模型/思考偏好跨重启保存。文件和授权必须由用户重新选择。
      const saved = Object.fromEntries(Object.entries(drafts).map(([id, d]) => [id, {
        text: d.text,
        parts: d.parts.filter((p) => p.message),
        ...(d.model && d.model !== defaultModelId && { model: d.model }),
        ...(d.thinkingEffort && d.thinkingEffort !== 'off' && { thinkingEffort: d.thinkingEffort, thinking: true }),
      }]));
      localStorage.setItem(storageKey, JSON.stringify(saved));
      failed(false);
    } catch { failed(true); }
  }, [drafts]);

  function patch(id: string, change: (draft: Draft) => Draft) {
    set((all) => {
      const next = { ...all }, d = change(all[id] ?? emptyDraft);
      const hasModel = d.model && d.model !== defaultModelId;
      const hasEffort = d.thinkingEffort && d.thinkingEffort !== 'off';
      if (!d.text && !d.parts.length && !d.thinking && !hasEffort && !hasModel && !d.once && !d.assistVision && d.skipFiles === undefined) {
        delete next[id];
      } else {
        next[id] = d;
      }
      return next;
    });
  }
  function attach(id: string, files: File[]) {
    const items: Part[] = files.slice(0, 6).map((file) => ({
      key: crypto.randomUUID(), title: file.name.slice(0, 160) || '剪贴板图片', text: '', issue: '正在读取…',
    }));
    patch(id, (d) => ({ ...d, parts: [...d.parts, ...items] }));
    items.forEach(async (part, index) => {
      const file = files[index]!;
      const next: Part = { key: part.key, title: part.title, text: '' };
      if (file.size > 10 * 1024 * 1024) next.issue = '超过 10 MB，请拆分后添加。';
      else try {
        next.segments = await window.chat.parseFile(next.title, await file.arrayBuffer());
      } catch (err) {
        next.issue = err instanceof Error ? err.message.split('Error: ').at(-1)! : '无法读取，请重试。';
      }
      patch(id, (d) => ({ ...d, parts: d.parts.map((p) => p.key === part.key ? next : p) }));
    });
  }
  return { drafts, patch, attach, storageError };
}

// 自动选择在本地完成。发送与预览共用结果，手动勾选以后不随输入改变。
function selection(part: Part, question: string) {
  const list = part.segments ?? [];
  if (part.selected) return part.selected;
  if (list.length <= 4) return list.map((_, i) => i);
  const terms = [...new Set(question.toLowerCase().slice(0, 500).match(/[a-z0-9_]+|[\u4e00-\u9fff]/g))];
  const positions = Array.from(question.matchAll(/第?\s*(\d+)\s*([页行段])/g));
  return list.map(({ location, text }, i) => {
    const body = (location + text).toLowerCase();
    const range = location.match(/第 (\d+)(?:–(\d+))? ([页行段])/);
    const direct = range && positions.some(([, n, unit]) => unit === range[3] &&
      Number(n) >= Number(range[1]) && Number(n) <= Number(range[2] ?? range[1]));
    const score = terms.reduce((n, term) => n + Number(body.includes(term)), direct ? 1000 : 0);
    return { i, score };
  }).sort((a, b) => b.score - a.score).slice(0, 4).map((r) => r.i).sort((a, b) => a - b);
}

export function payload(draft: Draft) {
  const selected = draft.parts.map((p) => selection(p, draft.text));
  const materials: Material[] = draft.parts.flatMap<Material>(({ key, title, text, message, segments }, i) =>
    segments ? selected[i]!.map((n) => ({ title, ...segments[n]!, attachment: key, reusable: !draft.once })) :
      [{ title, text, ...(message && { message }) }]);
  const size = materials.reduce((n, p) => n + p.text.length, 0);
  const images = materials.filter((m) => m.imageUrl).length;
  const issue = draft.parts.some((p, i) => p.segments && !selected[i]!.length) ? '请勾选片段或移除空文件。' :
    size > 12000 || images > 4 || materials.length > 16 ? '请减少勾选范围。最多 16 个片段、12,000 字和 4 张图。' : '';
  return { materials, selected, size, images, issue };
}

export type SelectParts = (key: string, indices: number[] | undefined) => void;
export function Materials({ parts, selected, select, remove, disabled = false }: {
  parts: Part[]; selected: number[][]; select: SelectParts; remove?: (key: string) => void; disabled?: boolean;
}) {
  const locked = disabled || !remove;
  return <div className="materials">{parts.map((p, i) => {
    const list = p.segments, chosen = selected[i]!;
    const first = list?.[chosen[0] ?? 0];
    return <div className="material" key={p.key}>
      {first?.imageUrl ? <img src={first.imageUrl} alt="本地预览"/> : p.message ? <Quote/> : <FileText/>}
      <details>
        <summary title={p.title}>{p.title}
          <small className={p.issue && !p.issue.startsWith('正在') ? 'error' : ''}>{p.issue || (list
            ? list.length === 1 ? first?.location + ' · 预览' :
              (p.selected ? '手动' : '自动') + '选取 ' + chosen.length + ' / ' + list.length + ' · 调整范围'
            : p.text.length + ' 字 · 预览')}</small>
        </summary>
        {list && <small>{/\.pdf$/i.test(p.title) ? '文字页仅提取正文，无文字页按图片处理。' :
          /\.docx$/i.test(p.title) ? '提取正文段落，不含插图和页眉。' :
          /\.xlsx$/i.test(p.title) ? '提取可见工作表的单元格及缓存值，不计算公式。' :
          /\.[ct]sv$/i.test(p.title) ? '按记录计行，后续片段附短首行。' : first?.imageUrl ? '图片仅发送首帧，长边最多 1600 像素。' : '按行提取正文。'}</small>}
        {list && list.length > 1 && <div className="pick-row">
          <span>仅发送勾选内容 · 自动选取最多 4 段</span>
          {remove && <><button type="button" disabled={locked} onClick={() => select(p.key, [])}>清空</button>
            <button type="button" disabled={locked} onClick={() => select(p.key, undefined)}>自动选取</button></>}
        </div>}
        {list && <div className="segments">{list.map((part, n) => <div key={n}>
          {list.length > 1 && <label>
            <input type="checkbox" checked={chosen.includes(n)} disabled={locked}
              onChange={(e) => select(p.key, e.target.checked ? [...chosen, n].sort((a, b) => a - b) : chosen.filter((j) => j !== n))}/>
            {part.location}</label>}
          {part.imageUrl ? <img loading="lazy" src={part.imageUrl} alt={part.location}/> :
            <pre>{part.text}</pre>}
        </div>)}</div>}
        {p.text && <pre>{p.text}</pre>}
      </details>
      {remove && <button type="button" className="icon" disabled={locked} title={'移除 ' + p.title} onClick={() => remove(p.key)}><X/></button>}
    </div>;
  })}</div>;
}
