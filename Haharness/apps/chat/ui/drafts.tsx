import { useEffect, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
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
      for (const draft of Object.values(saved)) {
        delete draft.mentions;
        draft.parts = [];
      }
      return saved;
    }
    catch { return {}; }
  });
  const [storageError, failed] = useState(false);
  useEffect(() => {
    try {
      // 只有文字和会话模型/思考偏好跨重启保存。文件和授权必须由用户重新选择。
      const saved = Object.fromEntries(Object.entries(drafts).map(([id, d]) => [id, {
        text: d.text,
        parts: [],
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
  const issue = draft.parts.some((p, i) => p.segments && !selected[i]!.length) ? '请至少选择一段内容，或移除空文件。' :
    size > 12000 || images > 4 || materials.length > 16 ? '超出当前可发送范围（最多 16 段、12,000 字或 4 张图），请移除部分文件或点击卡片调整。' : '';
  return { materials, selected, size, images, issue };
}

export type SelectParts = (key: string, indices: number[] | undefined) => void;

function AttachmentPreviewDialog({ part, chosen, disabled, select, onClose }: {
  part: Part;
  chosen: number[];
  disabled: boolean;
  select: SelectParts;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, []);
  const list = part.segments ?? [];
  const partial = list.length > 1 && chosen.length < list.length;

  return <dialog ref={dialogRef} className="attachment-preview-dialog" onClose={onClose}
    onClick={(e) => { if (e.target === dialogRef.current) onClose(); }}
    aria-label={'预览 ' + part.title}>
    <div className="preview-head">
      <div className="preview-title">
        <strong title={part.title}>{part.title}</strong>
        {partial && <small>当前仅发送 {chosen.length} / {list.length} 部分</small>}
      </div>
      <button type="button" className="icon" title="关闭预览" onClick={onClose}><X/></button>
    </div>
    {part.issue && <p className={part.issue.startsWith('正在') ? 'preview-note' : 'preview-note error'}>{part.issue}</p>}
    {list.length > 1 && <div className="preview-scope-bar">
      <span>勾选本次要发送的部分</span>
      <button type="button" disabled={disabled} onClick={() => select(part.key, undefined)}>恢复默认</button>
    </div>}
    <div className="preview-body">
      {list.length > 0 ? list.map((seg, n) => {
        const checked = chosen.includes(n);
        return <div key={n} className={'preview-segment' + (!checked ? ' excluded' : '')}>
          {list.length > 1 && <label className="preview-seg-label">
            <input type="checkbox" checked={checked} disabled={disabled}
              onChange={(e) => select(part.key, e.target.checked
                ? [...chosen, n].sort((a, b) => a - b)
                : chosen.filter((j) => j !== n))}/>
            <span>{seg.location}</span>
          </label>}
          {seg.imageUrl ? <img src={seg.imageUrl} alt={seg.location}/> : <pre>{seg.text}</pre>}
        </div>;
      }) : part.text ? <pre>{part.text}</pre> : null}
    </div>
  </dialog>;
}

export function Materials({ parts, selected, select, remove, disabled = false }: {
  parts: Part[]; selected: number[][]; select: SelectParts; remove?: (key: string) => void; disabled?: boolean;
}) {
  const locked = disabled || !remove;
  const [previewKey, setPreviewKey] = useState<string>();
  const previewIndex = previewKey ? parts.findIndex((p) => p.key === previewKey) : -1;
  const previewPart = previewIndex >= 0 ? parts[previewIndex] : undefined;
  const previewChosen = previewIndex >= 0 ? selected[previewIndex]! : [];

  return <>
    <div className="materials">{parts.map((p, i) => {
      const list = p.segments;
      const chosen = selected[i]!;
      const first = list?.[chosen[0] ?? 0];
      const isSingleImage = !p.issue && list?.length === 1 && !!first?.imageUrl;
      const isError = !!p.issue && !p.issue.startsWith('正在');
      const isPartial = !p.issue && !!list && list.length > 1 && chosen.length < list.length;

      if (isSingleImage) {
        return <div className="material image-thumb" key={p.key}>
          <button type="button" className="thumb-open" title={p.title} aria-label={'预览 ' + p.title}
            onClick={() => setPreviewKey(p.key)}>
            <img src={first!.imageUrl} alt={p.title}/>
          </button>
          {remove && <button type="button" className="thumb-remove" disabled={locked}
            title={'移除 ' + p.title} onClick={() => remove(p.key)}><X/></button>}
        </div>;
      }

      const sub = p.issue
        ? p.issue
        : isPartial
          ? `发送 ${chosen.length} / ${list!.length} 部分`
          : list && list.length > 1
            ? `${list.length} 部分`
            : '';

      return <div className={'material file-card' + (isError ? ' has-error' : '')} key={p.key}>
        <button type="button" className="file-card-open" title={p.title}
          disabled={!!p.issue && p.issue.startsWith('正在')}
          onClick={() => setPreviewKey(p.key)}>
          {first?.imageUrl ? <img className="file-card-thumb" src={first.imageUrl} alt=""/> : <FileText/>}
          <span className="file-card-info">
            <span className="file-card-name">{p.title}</span>
            {sub && <small className={isError ? 'error' : ''}>{sub}</small>}
          </span>
        </button>
        {remove && <button type="button" className="icon" disabled={locked}
          title={'移除 ' + p.title} onClick={() => remove(p.key)}><X/></button>}
      </div>;
    })}</div>
    {previewPart && <AttachmentPreviewDialog
      part={previewPart}
      chosen={previewChosen}
      disabled={locked}
      select={select}
      onClose={() => setPreviewKey(undefined)}
    />}
  </>;
}
