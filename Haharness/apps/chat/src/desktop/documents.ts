import { parse } from 'csv-parse/sync';
import { office, FileIssue } from './office.js';
import type { Segment } from './protocol.js';

function ranges(rows: { n: number; value: string }[], unit: string, prefix = '', table = false) {
  const blocks: Segment[] = [];
  let text = '', from = 0, to = 0;
  const first = table ? rows[0] : undefined;
  const heading = (n: number) => first && first.n !== n && first.value.length <= 500
    ? '首行 ' + first.n + ' | ' + first.value + '\n' : '';
  function flush() {
    if (text.trim()) blocks.push({ location: prefix + '第 ' + from + (to > from ? '–' + to : '') + ' ' + unit, text: heading(from) + text });
    text = '';
  }
  for (const { n, value } of rows) {
    if (text && text.length + value.length > 1500) flush();
    if (value.length > 1600) {
      for (let at = 0; at < value.length; at += 1500) {
        const part = value.slice(at, at + 1500);
        if (part.trim()) blocks.push({ location: prefix + '第 ' + n + ' ' + unit + ' · 片段 ' + (at / 1500 + 1), text: heading(n) + part });
      }
      continue;
    }
    if (!text) from = n;
    to = n;
    text += (text ? '\n' : '') + (table ? n + ' | ' : unit === '段' ? '第 ' + n + ' 段 | ' : '') + value;
  }
  flush();
  return blocks;
}

async function picture(data: Uint8Array): Promise<Segment> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(Buffer.from(data));
  if (!image.width || !image.height || image.width * image.height > 32_000_000)
    throw new FileIssue('图片尺寸无效或过大，请缩小后重试。');
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { text: '图片', location: canvas.width + ' × ' + canvas.height + ' · 首帧',
    imageUrl: canvas.toDataURL('image/jpeg', 0.9) };
}

async function pdf(data: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data, maxImageSize: 32_000_000, verbosity: 0 });
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw new FileIssue('PDF 超过 100 页，请拆分后重试。');
    const blocks: Segment[] = [];
    let scans = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const text = (await page.getTextContent()).items.flatMap((v) => 'str' in v ? [v.str] : []).join(' ').trim();
      const location = '第 ' + n + ' 页';
      if (text) {
        for (let at = 0; at < text.length; at += 1600) {
          const part = text.slice(at, at + 1600);
          if (part.trim()) blocks.push({ location: location + (text.length > 1600 ? ' · 片段 ' + (at / 1600 + 1) : ''), text: part });
        }
      } else {
        if (++scans > 8) throw new FileIssue('无文字层的页面超过 8 页，请拆分或先识别成文字。');
        const { createCanvas } = await import('@napi-rs/canvas');
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 1600 / Math.max(base.width, base.height) });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas: null, viewport,
          canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D }).promise;
        blocks.push({ location, text: '扫描页', imageUrl: canvas.toDataURL('image/jpeg', 0.9) });
      }
      page.cleanup();
      if (blocks.length > 1000) throw new FileIssue('PDF 正文过长，请拆分后重试。');
    }
    return blocks;
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException')
      throw new FileIssue('PDF 已加密，请先解密再添加。');
    throw error;
  } finally { await task.destroy(); }
}

export async function parseDocument(name: string, data: Uint8Array): Promise<Segment[]> {
  if (!data.length) throw new FileIssue('文件为空，请重新选择。');
  if (data.length > 10 * 1024 * 1024) throw new FileIssue('文件超过 10 MB，请拆分后添加。');
  const ext = name.split('.').at(-1)!.toLowerCase();
  let blocks: Segment[];
  try {
    if (ext === 'pdf') blocks = await pdf(data);
    else if (/^(png|jpe?g|webp|gif)$/.test(ext)) {
      if (![[137,80,78,71], [255,216,255], [82,73,70,70], [71,73,70]].some((header) =>
        header.every((b, i) => b === data[i]))) throw new FileIssue('图片无法识别，请移除或改传文字。');
      blocks = [await picture(data)];
    } else if (ext === 'docx' || ext === 'xlsx') {
      blocks = office(data, ext === 'docx').flatMap(({ name, rows }) =>
        ranges(rows, name ? '行' : '段', name ? name + ' · ' : '', !!name));
    } else {
      if (!/^(txt|md|mdx|json|csv|tsx?|jsx?|py|css|html|log|ya?ml|rs|go|java|cpp|sql|sh|xml|c|h|cs|toml|vue|tsv)$/.test(ext))
        throw new FileIssue('格式暂不支持，请另存为 UTF-8 文本、PDF、DOCX、XLSX 或图片。');
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(data);
      if (raw.includes('\0')) throw new Error();
      if (raw.length > 1_000_000) throw new FileIssue('正文超过 100 万字，请先拆分。');
      const table = ext === 'csv' || ext === 'tsv';
      const lines = table ? (parse(raw, { relax_column_count: true, delimiter: ext === 'csv' ? ',' : '\t' }) as string[][])
        .map((row) => JSON.stringify(row)) : raw.split(/\r\n?|\n/);
      blocks = ranges(lines.map((value, i) => ({ value, n: i + 1 })), '行', '', table);
    }
    if (!blocks.length) throw new FileIssue('没有可读取的正文，请导出文字或添加截图。');
    if (blocks.length > 1000 || blocks.reduce((n, p) => n + p.text.length, 0) > 1_000_000)
      throw new FileIssue('正文超过 100 万字或 1000 个片段，请先拆分。');
    return blocks;
  } catch (error) {
    if (error instanceof FileIssue) throw error;
    throw new FileIssue('文件损坏或编码不支持，请重新导出、改传 UTF-8 文字或截图。');
  }
}
