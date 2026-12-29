import { useEffect, useRef, useState } from 'react';
import { FileText, Quote, ScanText, Search, X } from 'lucide-react';
import { Link } from './answers.js';
import type { DeepSeekModelId, ImageSearchHit, Material, OcrPageStatus, OcrPurpose, Segment, Choice, Mention, ReasoningEffort } from '../src/desktop/protocol.js';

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
  const issue = draft.parts.some((p, i) => p.segments && !selected[i]!.length) ? '请勾选片段或移除空文件。' :
    size > 12000 || images > 4 || materials.length > 16 ? '请减少勾选范围。最多 16 个片段、12,000 字和 4 张图。' : '';
  return { materials, selected, size, images, issue };
}

export type SelectParts = (key: string, indices: number[] | undefined) => void;

function cleanError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const msg = err.message.split('Error: ').at(-1)?.trim();
  return msg || fallback;
}

function MaterialMediaTools({ part, chosen, disabled, onOcrApply, onAddQuote }: {
  part: Part;
  chosen: number[];
  disabled: boolean;
  onOcrApply?: ((key: string, segments: Segment[]) => void) | undefined;
  onAddQuote?: ((material: Material) => void) | undefined;
}) {
  const list = part.segments ?? [];
  const imageIndices = chosen.filter((n) => !!list[n]?.imageUrl);
  const nonImageCount = chosen.length - imageIndices.length;
  const [panel, setPanel] = useState<'none' | 'ocr' | 'imageSearch'>('none');
  const [purpose, setPurpose] = useState<OcrPurpose>('text_recognition');
  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [ocrWarnings, setOcrWarnings] = useState<{ location: string; status: OcrPageStatus; detail: string; preview?: string }[]>([]);
  const [hits, setHits] = useState<ImageSearchHit[] | null>(null);
  const opRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (opRef.current) void window.chat.cancelMediaOp(opRef.current);
  }, []);

  if (!imageIndices.length && !notice && !error && !ocrWarnings.length && !hits) return null;

  function cancelActive() {
    const currentOp = opRef.current;
    if (currentOp) {
      opRef.current = null;
      void window.chat.cancelMediaOp(currentOp);
    }
    setBusy(false);
    setPanel('none');
  }

  async function runOcr() {
    if (!onOcrApply || busy || !imageIndices.length) return;
    const opId = crypto.randomUUID();
    opRef.current = opId;
    setBusy(true);
    setError('');
    setNotice('');
    setOcrWarnings([]);
    try {
      const targetPages = imageIndices.map((idx) => {
        const seg = list[idx]!;
        return {
          location: seg.location,
          ...(seg.imageUrl ? { imageUrl: seg.imageUrl } : {}),
        };
      });
      const res = await window.chat.recognizeOcr(opId, {
        confirmed: true,
        title: part.title,
        purpose,
        pages: targetPages,
      });
      if (opRef.current !== opId) return;
      const nextSegments = list.map((seg) => ({ ...seg }));
      let replaced = 0;
      const warnings: { location: string; status: OcrPageStatus; detail: string; preview?: string }[] = [];
      imageIndices.forEach((segIdx, pos) => {
        const recognized = res.pages[pos];
        if (!recognized) {
          warnings.push({ location: list[segIdx]!.location, status: 'incomplete', detail: '服务端未返回该页结果，已保留原图。' });
          return;
        }
        if (recognized.status !== 'ok') {
          warnings.push({
            location: recognized.location,
            status: recognized.status,
            detail: recognized.error ?? '识别不完整，已保留原图。',
            ...(recognized.text ? { preview: recognized.text } : {}),
          });
          return;
        }
        const baseLoc = nextSegments[segIdx]!.location.replace(/ · OCR$/, '');
        nextSegments[segIdx] = {
          location: `${baseLoc} · OCR`,
          text: recognized.text,
        };
        replaced++;
      });
      if (replaced > 0) {
        onOcrApply(part.key, nextSegments);
      }
      setOcrWarnings(warnings);
      setPanel('none');
      if (warnings.length === 0) {
        setNotice(`已完成 ${replaced} 页 OCR 文字识别，已保留页码与来源并替换所选图片片段。`);
      } else if (replaced > 0) {
        setNotice(`已完成 ${replaced} 页 OCR 替换，另有 ${warnings.length} 页未完整识别并已保留原图。`);
        setError(warnings.map((w) => `${w.location}：${w.detail}`).join(' '));
      } else {
        setError(warnings.map((w) => `${w.location}：${w.detail}`).join(' '));
      }
    } catch (err) {
      if (opRef.current !== opId) return;
      setError(cleanError(err, 'OCR 识别失败，原图片已保留。'));
    } finally {
      if (opRef.current === opId) opRef.current = null;
      setBusy(false);
    }
  }

  async function runImageSearch() {
    if (busy || imageIndices.length !== 1) return;
    const imgSeg = list[imageIndices[0]!];
    if (!imgSeg?.imageUrl) return;
    const opId = crypto.randomUUID();
    opRef.current = opId;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await window.chat.imageSearchByImage(opId, {
        confirmed: true,
        imageDataUrl: imgSeg.imageUrl,
        ...(searchQuery.trim() && { query: searchQuery.trim() }),
      });
      if (opRef.current !== opId) return;
      setHits(res.results);
      setPanel('none');
      if (!res.results.length) setNotice('未找到匹配的公开图片来源。');
    } catch (err) {
      if (opRef.current !== opId) return;
      setError(cleanError(err, '以图搜图失败，原图片已保留。'));
    } finally {
      if (opRef.current === opId) opRef.current = null;
      setBusy(false);
    }
  }

  function quoteHits() {
    if (!onAddQuote || !hits?.length) return;
    const lines = hits.slice(0, 6).map((hit, idx) => {
      const meta = [hit.siteName, hit.publishedAt, hit.width && hit.height ? `${hit.width}×${hit.height}` : '']
        .filter(Boolean).join(' · ');
      const detail = [hit.title, hit.pageUrl, meta, hit.snippet || hit.alt].filter(Boolean).join('\n');
      return `[${idx + 1}] ${detail}`;
    }).join('\n\n');
    onAddQuote({
      title: `以图搜图来源 · ${part.title}`,
      text: lines.slice(0, 6000),
    });
    setNotice('已将搜图来源文字添为草稿引用。');
  }

  return <div className="media-tools">
    {imageIndices.length > 0 && <div className="media-actions">
      {onOcrApply && <button type="button" disabled={disabled || busy}
        onClick={() => { setError(''); setNotice(''); setPanel(panel === 'ocr' ? 'none' : 'ocr'); }}>
        <ScanText/>OCR 识别文字
      </button>}
      <button type="button" disabled={disabled || busy || imageIndices.length !== 1}
        title={imageIndices.length !== 1 ? '以图搜图仅支持单张图片，请只勾选 1 张图' : '将当前单张图片发送至 DeepSeek 以图搜图服务'}
        onClick={() => { setError(''); setNotice(''); setPanel(panel === 'imageSearch' ? 'none' : 'imageSearch'); }}>
        <Search/>以图搜图
      </button>
    </div>}

    {panel === 'ocr' && <div className="media-panel" role="region" aria-label="OCR 识别确认">
      <p>
        仅将当前勾选的 {imageIndices.length} 页图片发送至 DeepSeek OCR 服务
        {nonImageCount > 0 ? `（其余 ${nonImageCount} 段纯文本已在本地提取，未选页面绝不外发）` : '（未选页面绝不外发）'}。
        OCR 仅提取文字，图表语义仍走视觉分析，可能产生额外费用。
      </p>
      <div className="media-controls">
        <label>识别模式
          <select aria-label="OCR 识别模式" value={purpose} disabled={busy}
            onChange={(e) => setPurpose(e.target.value as OcrPurpose)}>
            <option value="text_recognition">纯文字识别</option>
            <option value="rich_layout_recognition">版面与表格识别</option>
          </select>
        </label>
        <button type="button" onClick={cancelActive}>{busy ? '停止' : '取消'}</button>
        <button type="button" className="confirm-media" disabled={busy} onClick={() => void runOcr()}>
          {busy ? '正在识别…' : '确认识别'}
        </button>
      </div>
    </div>}

    {panel === 'imageSearch' && <div className="media-panel" role="region" aria-label="以图搜图确认">
      <p>
        仅将当前选中的 1 张图片发送至 DeepSeek 以图搜图服务（不含对话历史与其他文件，不开启普通联网，不自动加载外部图片，可能产生额外费用）。
      </p>
      <input type="text" aria-label="搜图补充词" value={searchQuery} disabled={busy} maxLength={200}
        placeholder="可选：补充公开检索关键词…" onChange={(e) => setSearchQuery(e.target.value)}/>
      <div className="media-controls">
        <button type="button" onClick={cancelActive}>{busy ? '停止' : '取消'}</button>
        <button type="button" className="confirm-media" disabled={busy} onClick={() => void runImageSearch()}>
          {busy ? '正在搜图…' : '确认搜图'}
        </button>
      </div>
    </div>}

    {error && <small className="error media-feedback" role="alert">{error}</small>}
    {notice && <small className="media-feedback" role="status">{notice}</small>}
    {ocrWarnings.some((w) => w.preview) && <details className="ocr-partial">
      <summary>查看未替换页面的截断片段（仅供参考，原图已保留）</summary>
      {ocrWarnings.filter((w) => w.preview).map((w, idx) => <div key={w.location + idx}>
        <strong>{w.location}</strong>
        <pre>{w.preview}</pre>
      </div>)}
    </details>}

    {hits && hits.length > 0 && <div className="image-search-results" role="region" aria-label="以图搜图结果">
      <div className="image-search-head">
        <strong>公开图片来源 · {hits.length} 条</strong>
        <small>仅显示文字元数据与安全链接，不自动加载外部图片</small>
        {onAddQuote && <button type="button" disabled={disabled} onClick={quoteHits}>添为文字引用</button>}
        <button type="button" onClick={() => setHits(null)}>收起</button>
      </div>
      <ul>
        {hits.map((hit, idx) => <li key={hit.pageUrl + idx}>
          <Link url={hit.pageUrl}>{hit.title}</Link>
          <small>
            {[hit.siteName, hit.publishedAt, hit.width && hit.height ? `${hit.width}×${hit.height}` : '']
              .filter(Boolean).join(' · ') || hit.pageUrl}
          </small>
          {(hit.snippet || hit.alt) && <p>{hit.snippet || hit.alt}</p>}
        </li>)}
      </ul>
    </div>}
  </div>;
}

export function Materials({ parts, selected, select, remove, disabled = false, onOcrApply, onAddQuote }: {
  parts: Part[]; selected: number[][]; select: SelectParts; remove?: (key: string) => void; disabled?: boolean;
  onOcrApply?: ((key: string, segments: Segment[]) => void) | undefined;
  onAddQuote?: ((material: Material) => void) | undefined;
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
        {list && remove && <MaterialMediaTools part={p} chosen={chosen} disabled={locked}
          onOcrApply={onOcrApply} onAddQuote={onAddQuote}/>}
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
