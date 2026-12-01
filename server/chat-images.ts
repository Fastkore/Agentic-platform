import path from 'node:path';
import { imageSize } from 'image-size';
import type { Attachment, Project } from '../shared/types.js';
import type { ExecutionProvider } from '../shared/execution-accounts.js';
import { maxUploadBytes, type FileStorage } from './file-storage.js';
import { BridgeError } from './store.js';

const imageTypes = new Map([
  ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.jfif', 'jpeg'], ['.png', 'png'], ['.webp', 'webp'], ['.gif', 'gif'],
]);
const otherImageTypes = new Set(['.avif', '.bmp', '.heic', '.heif', '.ico', '.svg', '.tif', '.tiff']);
export const maxChatImages = 8;
export const maxChatImageBytes = maxUploadBytes;
// Base64 encoding rounds each file up separately. Allow space for up to eight prefixes.
export const maxChatImageUrlLength = 4 * Math.ceil(maxChatImageBytes / 3) + 32;
export const maxChatImagePayload = maxChatImageUrlLength + maxChatImages * 64;
export const chatImageUrlPattern = '^data:image/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$';
export const chatImagesUnsupportedProvider = 'Для просмотра изображений выберите модель ChatGPT или GLM либо GigaChat с поддержкой изображений.';

export function supportsChatImages(provider?: ExecutionProvider) {
  return !provider || provider === 'codex' || provider === 'glm' || provider === 'gigachat';
}

function extension(name: string) { return path.extname(name).toLowerCase(); }

export function isChatImage(file: Attachment) {
  const ext = extension(file.name);
  return imageTypes.has(ext) || otherImageTypes.has(ext);
}

export function validateChatImages(files: Attachment[], provider?: ExecutionProvider) {
  if (files.some(file => !imageTypes.has(extension(file.name)))) {
    throw new BridgeError('Для просмотра прикрепите изображение в формате JPG, PNG, WebP или GIF.', 415);
  }
  if (files.length > maxChatImages || files.reduce((total, file) => total + file.size, 0) > maxChatImageBytes) {
    throw new BridgeError('К сообщению можно прикрепить до 8 изображений общим размером до 20 МБ.', 413);
  }
  if (provider === 'gigachat' && files.some(file => !['jpeg', 'png'].includes(imageTypes.get(extension(file.name)) ?? '') || file.size > 15 * 1024 * 1024)) {
    throw new BridgeError('GigaChat принимает изображения JPG или PNG размером до 15 МБ каждое.', 415);
  }
}

function imageType(contents: Buffer) {
  if (contents.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (contents.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const header = contents.toString('ascii', 0, 12);
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'webp';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
}

export function chatImageUrl(contents: Buffer, mimeType: string) {
  if ('image/' + imageType(contents) !== mimeType) throw new BridgeError('Байты изображения не соответствуют указанному формату.', 415);
  return 'data:' + mimeType + ';base64,' + contents.toString('base64');
}

function asksAboutImageColor(question: string) {
  return /цвет|оттен(?:ок|к)|окраск|палитр|\b(?:colou?rs?|hues?|palette|rgba?|hex)\b/iu.test(question);
}

// Point samples give the model verifiable color evidence without changing the image
// or treating the background at one point as the color of an entire object.
async function sampleImageColors(bytes: Buffer) {
  const { type, width, height, orientation } = imageSize(bytes);
  if (!['png', 'jpg', 'gif', 'webp'].includes(type ?? '') ||
      !width || !height || width * height > 12_000_000 || (orientation && orientation !== 1)) return;
  const { createCanvas, loadImage } = await import('@napi-rs/canvas');
  const image = await loadImage(bytes);
  if (image.width !== width || image.height !== height) return;
  const positions = (size: number) => [1, 3, 5].map(n => Math.floor(n * size / 6));
  const x = positions(width), y = positions(height);
  const ctx = createCanvas(3, 3).getContext('2d', { colorSpace: 'srgb' });
  ctx.imageSmoothingEnabled = false;
  for (const [row, sy] of y.entries()) {
    for (const [col, sx] of x.entries()) ctx.drawImage(image, sx, sy, 1, 1, col, row, 1, 1);
  }
  const pixels = Buffer.from(ctx.getImageData(0, 0, 3, 3).data);
  const rgba = y.map((_, row) => x.map((_, col) => {
    const offset = (row * 3 + col) * 4;
    return '#' + pixels.toString('hex', offset, offset + 4);
  }));
  return { width, height, x, y, rgba };
}

export async function imageColorContext(urls: string[] | undefined, question: string, signal: AbortSignal) {
  if (!urls?.length || !asksAboutImageColor(question)) return '';
  const observations = [];
  for (const [index, url] of urls.entries()) {
    signal.throwIfAborted();
    const comma = url.indexOf(',');
    if (!/^data:image\/(?:png|jpeg|webp|gif);base64$/.test(url.slice(0, comma))) continue;
    try {
      const sample = await sampleImageColors(Buffer.from(url.slice(comma + 1), 'base64'));
      if (sample) observations.push({ image: index + 1, ...sample });
    } catch { /* Optional pixel measurements; the original visual input remains available. */ }
    signal.throwIfAborted();
  }
  if (!observations.length) return '';
  return 'Измеренные пиксели первого кадра вложений. Столбцы x слева направо, строки y сверху вниз, начало координат (0,0). ' +
    'rgba содержит sRGB в формате #RRGGBBAA, AA — непрозрачность. Сверяй цвет нужной области с точками, попадающими в неё.\n' +
    JSON.stringify(observations);
}

export async function readChatImages(files: Attachment[], project: Project, storage: FileStorage, signal: AbortSignal) {
  if (!files.length) return undefined;
  validateChatImages(files);
  const urls: string[] = [];
  let bytes = 0;
  for (const file of files) {
    const contents = await storage.read(project, file, signal);
    bytes += contents.length;
    if (bytes > maxChatImageBytes) throw new BridgeError('Общий размер изображений превышает 20 МБ.', 413);
    const type = imageType(contents);
    if (type !== imageTypes.get(extension(file.name))) {
      throw new BridgeError('Формат изображения не совпадает с расширением файла.', 415);
    }
    urls.push('data:image/' + type + ';base64,' + contents.toString('base64'));
  }
  return urls;
}
