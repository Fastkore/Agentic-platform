import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import path from 'node:path';
import { zipSync } from 'fflate';
import readExcelFile from 'read-excel-file/node';
import { Open } from 'unzipper-esm';

const MiB = 1024 * 1024;
async function xlsxText(archive: Buffer) {
  const directory = await Open.buffer(archive);
  if (directory.files.length > 256 || directory.files.reduce((sum, file) => sum + file.uncompressedSize, 0) > 24 * MiB) {
    throw new Error('XLSX archive exceeds preview limits');
  }
  const xml: Record<string, Uint8Array> = Object.create(null);
  let total = 0;
  for (const file of directory.files) {
    if (file.type === 'Directory' || !/\.(?:xml|rels)$/i.test(file.path)) continue;
    if (file.uncompressedSize > 8 * MiB || Object.hasOwn(xml, file.path)) throw new Error('Invalid XLSX entry');
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of file.stream()) {
      size += chunk.length;
      total += chunk.length;
      if (size > file.uncompressedSize || total > 24 * MiB) throw new Error('XLSX expansion exceeds preview limits');
      chunks.push(chunk as Buffer);
    }
    if (size !== file.uncompressedSize) throw new Error('Invalid XLSX archive');
    xml[file.path] = Buffer.concat(chunks, size);
  }
  // Parse a fresh ZIP built from the bounded XML, so both readers see the same entries and sizes.
  const sheets = await readExcelFile(Buffer.from(zipSync(xml, { level: 0 })));
  return sheets.slice(0, 6).map(sheet => {
    const rows = sheet.data.slice(0, 25).map(row => row.slice(0, 16).map(cell => String(cell ?? '').slice(0, 250)).join(' | '));
    return `Лист: ${sheet.sheet}\n${rows.join('\n')}`;
  }).join('\n\n').slice(0, 8000);
}

async function xlsText(bytes: Buffer) {
  if (bytes.readUInt16LE(0) === 0x4b50) return xlsxText(bytes);
  const ole = bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  const biff = [0x0009, 0x0209, 0x0409, 0x0809].includes(bytes.readUInt16LE(0));
  if (!ole && !biff) throw new Error('Invalid legacy workbook');
  const { read, utils } = await import('xlsx');
  const book = read(bytes, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false });
  const lines: string[] = [];
  for (const name of book.SheetNames.slice(0, 6)) {
    const sheet = book.Sheets[name];
    if (!sheet?.['!ref']) continue;
    const { s, e } = utils.decode_range(sheet['!ref']);
    lines.push('Лист: ' + name);
    for (let r = s.r; r <= e.r; r++) {
      if (r === s.r + 20 && e.r - s.r >= 25) {
        lines.push('[Промежуточные строки пропущены]');
        r = e.r - 4;
      }
      const cells = [];
      for (let c = s.c; c <= Math.min(e.c, s.c + 15); c++) {
        const cell = sheet[utils.encode_cell({ r, c })];
        cells.push(cell ? utils.format_cell(cell).slice(0, 250) : '');
      }
      lines.push(cells.join(' | '));
    }
    if (e.c - s.c >= 16) lines.push('[Показаны первые 16 столбцов]');
  }
  if (book.SheetNames.length > 6) lines.push('[Показаны первые 6 листов]');
  const text = lines.join('\n');
  return text.length > 8000 ? text.slice(0, 7950) + '\n[Выдержка сокращена]' : text;
}

async function readPdf(data: Uint8Array, imagePages: number) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')).replaceAll('\\', '/');
  const task = getDocument({
    data, useSystemFonts: false, maxImageSize: imagePages ? 32_000_000 : 4_000_000,
    standardFontDataUrl: pdfRoot + '/standard_fonts/', cMapUrl: pdfRoot + '/cmaps/', wasmUrl: pdfRoot + '/wasm/',
  });
  try {
    const doc = await task.promise;
    if (imagePages) {
      const images: string[] = [];
      const factory = doc.canvasFactory as { create(w:number,h:number): { canvas: NonNullable<Parameters<Awaited<ReturnType<typeof doc.getPage>>['render']>[0]['canvas']> & { toBuffer(type:string): Buffer } } };
      for (let n = 1; n <= Math.min(imagePages, doc.numPages); n++) {
        const page = await doc.getPage(n);
        const size = page.getViewport({scale:1});
        const viewport = page.getViewport({scale:1800 / Math.max(size.width,size.height)});
        const {canvas} = factory.create(Math.ceil(viewport.width),Math.ceil(viewport.height));
        await page.render({canvas,viewport}).promise;
        images.push('data:image/jpeg;base64,' + canvas.toBuffer('image/jpeg').toString('base64'));
        page.cleanup();
      }
      return {pages:doc.numPages, images};
    }
    let text = '';
    for (let page = 1; page <= Math.min(5, doc.numPages); page++) {
      const content = await (await doc.getPage(page)).getTextContent();
      text += `Страница ${page}\n` + content.items.map(item => 'str' in item ? item.str : '').join(' ') + '\n';
      if (text.length >= 8000) break;
    }
    return text.slice(0, 8000);
  } finally { await task.destroy(); }
}
const { kind, input, pages } = workerData;
parentPort!.postMessage(kind === 'xls' ? await xlsText(Buffer.from(input)) : kind === 'xlsx' ? await xlsxText(Buffer.from(input)) : await readPdf(input,kind === 'drawing' ? pages : 0));
