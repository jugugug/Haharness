import { unzipSync } from 'fflate';
import { createRequire } from 'node:module';

// saxes 的发布声明不兼容 exactOptionalPropertyTypes，限定到实际使用的事件接口。
interface Parser {
  on(event: 'opentag', listener: (tag: { name: string; attributes: Record<string, string> }) => void): void;
  on(event: 'doctype' | 'text' | 'closetag', listener: (text: string) => void): void;
  write(value: string): Parser;
  close(): void;
}
const { SaxesParser } = createRequire(import.meta.url)('saxes') as { SaxesParser: new () => Parser };

export class FileIssue extends Error {}
const large = () => new FileIssue('文档展开后过大，请拆分或另存为文本。');

function xml(raw: Uint8Array | undefined, open: (tag: string, attributes: Record<string, string>) => void,
  close: (tag: string) => void = () => {}, content: (value: string, tag: string) => void = () => {}) {
  if (!raw) throw new Error('缺少文档结构');
  const parser = new SaxesParser();
  const stack: string[] = [];
  parser.on('doctype', () => { throw new Error('无效文档'); });
  parser.on('opentag', ({ attributes, name }) => {
    const tag = name.split(':').at(-1)!;
    stack.push(tag);
    open(tag, attributes);
  });
  parser.on('text', (v) => content(v, stack.at(-1)!));
  parser.on('closetag', () => close(stack.pop()!));
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(raw)).close();
}

export function office(data: Uint8Array, word: boolean) {
  if (data[0] === 0xd0 && data[1] === 0xcf || data[0] === 80 && data[1] === 75 && (data[6]! & 1))
    throw new FileIssue('文件可能已加密，请先解密并另存为 DOCX 或 XLSX。');
  let size = 0, entries = 0;
  const files = unzipSync(data, { filter(item) {
    if (++entries > 3000) throw large();
    const needed = word ? item.name === 'word/document.xml' :
      /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(item.name);
    if (needed && (size += item.originalSize) > 16_000_000) throw large();
    return needed;
  } });
  type Row = { n: number; value: string };
  const output: { name: string; rows: Row[] }[] = [];
  if (word) {
    const rows: Row[] = [];
    let text = '', n = 0;
    xml(files['word/document.xml'], (tag) => {
      if (tag === 'br' || tag === 'tab') text += ' ';
    }, (tag) => {
      if (tag !== 'p') return;
      n++;
      if (text.trim()) rows.push({ n, value: text });
      text = '';
    }, (v, tag) => { if (tag === 't') text += v; });
    return [{ name: '', rows }];
  }
  const shared: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    let text = '';
    xml(files['xl/sharedStrings.xml'], () => {}, (tag) => {
      if (tag === 'si') { shared.push(text); text = ''; }
    }, (v, tag) => { if (tag === 't') text += v; });
  }
  const targets = new Map<string, string>();
  xml(files['xl/_rels/workbook.xml.rels'], (tag, attrs) => {
    if (tag === 'Relationship' && attrs.Target && attrs.Id && attrs.TargetMode !== 'External') {
      targets.set(attrs.Id, attrs.Target.startsWith('/') ? attrs.Target.slice(1) : 'xl/' + attrs.Target);
    }
  });
  const seen = new Set<string>();
  xml(files['xl/workbook.xml'], (tag, attrs) => {
    if (tag !== 'sheet' || ['hidden', 'veryHidden'].includes(attrs.state ?? '')) return;
    const path = targets.get(attrs['r:id']!);
    if (!path || seen.has(path) || !path.startsWith('xl/worksheets/')) return;
    seen.add(path);
    const rows: Row[] = [];
    let n = 0, cell = '', kind = '', text = '', cells: string[] = [], hidden = false;
    xml(files[path], (t, a) => {
      if (t === 'row') { n = Number(a.r || n + 1); hidden = a.hidden === '1' || a.hidden === 'true'; }
      if (t === 'c') { cell = a.r || ''; kind = a.t || ''; text = ''; }
    }, (t) => {
      if (t === 'c' && text) {
        const value = kind === 's' ? shared[Number(text)] : text;
        if (value) {
          size += value.length;
          if (size > 20_000_000) throw large();
          cells.push(cell + '=' + value);
        }
      }
      if (t === 'row') {
        if (cells.length && !hidden) rows.push({ n, value: cells.join(' | ') });
        cells = [];
      }
    }, (v, t) => { if (t === 'v' || t === 't') text += v; });
    output.push({ name: attrs.name?.slice(0, 60) ?? '表格', rows });
  });
  return output;
}
