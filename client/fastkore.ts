import type { FastkoreNavigationTarget } from '../shared/types';
import { parseFastkoreCardUri } from '../shared/fastkore-url';

export interface WebViewHost {
  readonly platform?: 'android';
  postMessage(value: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}
type MessageListener = (event: { data: unknown }) => void;
interface AndroidChannel extends Omit<WebViewHost, 'postMessage'> {
  postMessage(json: string): void;
}

export const androidChannel = () => (window as Window & { FastkoreAndroid?: AndroidChannel }).FastkoreAndroid;
export const desktopChannel = () => (window as Window & { chrome?: { webview?: WebViewHost } }).chrome?.webview;

export function androidWebViewHost(channel: AndroidChannel): WebViewHost {
  const listeners = new Map<MessageListener, MessageListener>();
  return {
    platform: 'android',
    postMessage: value => channel.postMessage(JSON.stringify(value)),
    addEventListener(type, listener) {
      if (listeners.has(listener)) return;
      const receive: MessageListener = ({ data }) => {
        if (typeof data !== 'string') return;
        let value: unknown;
        try { value = JSON.parse(data); } catch { return; }
        listener({ data: value });
      };
      listeners.set(listener, receive);
      channel.addEventListener(type, receive);
    },
    removeEventListener(type, listener) {
      const receive = listeners.get(listener);
      if (receive) channel.removeEventListener(type, receive);
      listeners.delete(listener);
    },
  };
}

let androidHost: WebViewHost | undefined;
export function webViewHost(): WebViewHost | undefined {
  const desktop = desktopChannel();
  if (desktop) return desktop;
  const android = androidChannel();
  if (android) return androidHost ??= androidWebViewHost(android);
}

export function hostRequestId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function openFastkoreBrowser(url: string) {
  const host = webViewHost();
  if (!host) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const request_id = hostRequestId();
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      host.removeEventListener('message', receive);
      resolve(ok);
    };
    const receive = ({ data }: { data: unknown }) => {
      if (!data || typeof data !== 'object') return;
      const { type, version, request_id: id, ok } = data as Record<string, unknown>;
      if (type === 'fastkore.browser_result' && version === 1 && id === request_id && typeof ok === 'boolean') finish(ok);
    };
    const timer = setTimeout(() => finish(false), 1800);
    host.addEventListener('message', receive);
    try { host.postMessage({ type: 'fastkore.open_browser', version: 1, request_id, url }); }
    catch { finish(false); }
  });
}
export type Theme = 'light' | 'dark';
export function parseHostTheme(value: unknown): Theme | null {
  if (!value || typeof value !== 'object') return null;
  const { type, version, theme } = value as Record<string, unknown>;
  return type === 'fastkore.ui' && version === 1 && (theme === 'light' || theme === 'dark') ? theme : null;
}

export function parseHostScreenshotCapability(value: unknown): boolean | undefined {
  if (!value || typeof value !== 'object') return;
  const { type, version, capabilities } = value as Record<string, unknown>;
  if (type === 'fastkore.ui' && version === 1 && Array.isArray(capabilities)) return capabilities.includes('screenshot');
}

const screenshotErrors = {
  page_unavailable: 'Страница Fastkore недоступна для снимка.',
  capture_failed: 'Не удалось сделать скриншот.',
  busy: 'Fastkore уже делает скриншот. Повторите попытку.',
};
const maxScreenshotBytes = 20 * 1024 * 1024;

export function parseHostScreenshotResult(value: unknown, requestId: string): { file: File; preview: string } | { error: string } | undefined {
  if (!value || typeof value !== 'object') return;
  const { type, version, request_id, ok, mime_type, data_base64, error } = value as Record<string, unknown>;
  if (type !== 'fastkore.screenshot.result' || version !== 1 || request_id !== requestId) return;
  if (ok === false && typeof error === 'string' && Object.hasOwn(screenshotErrors, error)) {
    return { error: screenshotErrors[error as keyof typeof screenshotErrors] };
  }
  if (ok !== true || mime_type !== 'image/png' || typeof data_base64 !== 'string') {
    return { error: screenshotErrors.capture_failed };
  }
  const tooLarge = 'Скриншот превышает 20 МБ.';
  if (data_base64.length > 4 * Math.ceil(maxScreenshotBytes / 3)) return { error: tooLarge };
  if (/[^A-Za-z0-9+/=]/.test(data_base64)) return { error: screenshotErrors.capture_failed };
  try {
    const binary = atob(data_base64);
    if (binary.length > maxScreenshotBytes) return { error: tooLarge };
    if (!binary.startsWith('\x89PNG\r\n\x1a\n')) return { error: screenshotErrors.capture_failed };
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return { file: new File([bytes], 'Скриншот.png', { type: mime_type }), preview: `data:image/png;base64,${data_base64}` };
  } catch {
    return { error: screenshotErrors.capture_failed };
  }
}

const navigationErrors = {
  target_unavailable: 'В Fastkore эта карточка или плитка недоступна.',
  wrong_installation: 'Откройте чат в той установке Fastkore, к которой он привязан.',
  invalid_target: 'Fastkore не смог прочитать ссылку на карточку или плитку.',
  navigation_failed: 'Не удалось открыть карточку или плитку в Fastkore.',
  navigation_timeout: 'Истекло время ожидания ответа ERP.',
  not_ready: 'Окно Fastkore ещё не готово. Повторите попытку.',
};

export function openFastkoreTarget(host: WebViewHost, target: FastkoreNavigationTarget, signal: AbortSignal, onAccepted?: () => void) {
  return new Promise<string | null>(resolve => {
    if (signal.aborted) { resolve(null); return; }
    const request_id = hostRequestId();
    const base = { version: 1, request_id, installation_id: target.installationId };
    let accepted = false;
    const finish = (message: string | null) => {
      clearTimeout(timer);
      host.removeEventListener('message', receive);
      signal.removeEventListener('abort', abort);
      resolve(message);
    };
    const abort = () => finish(null);
    const receive = ({ data }: { data: unknown }) => {
      if (!data || typeof data !== 'object') return;
      const { type, version, request_id: id, ok, error } = data as Record<string, unknown>;
      if (version !== 1 || id !== request_id) return;
      if (type === 'fastkore.navigation_accepted' && host.platform === 'android' && !accepted) {
        accepted = true;
        // The APK now owns the ERP deadline and returns the final result, including a timeout.
        clearTimeout(timer);
        onAccepted?.();
        return;
      }
      if (type !== 'fastkore.navigation_result' || typeof ok !== 'boolean') return;
      if (!ok && error === 'target_unavailable' && host.platform === 'android' && 'tileId' in target) {
        finish('Эта плитка недоступна в мобильном Fastkore');
        return;
      }
      finish(ok ? null : typeof error === 'string' && Object.hasOwn(navigationErrors, error)
        ? navigationErrors[error as keyof typeof navigationErrors] : navigationErrors.navigation_failed);
    };
    const timer = setTimeout(() => finish('Fastkore не ответил. Откройте цель вручную или обновите клиент.'), 5000);
    host.addEventListener('message', receive);
    signal.addEventListener('abort', abort, { once: true });
    try {
      if ('entityUri' in target) {
        const card = parseFastkoreCardUri(target.entityUri);
        if (!card) { finish(navigationErrors.invalid_target); return; }
        const ids = host.platform === 'android' ? { entity_set_id: card.entitySetId, entity_id: card.entityId } : {};
        host.postMessage({ ...base, type: 'fastkore.open_entity', entity_uri: card.uri, ...ids });
      } else {
        host.postMessage({ ...base, type: 'fastkore.open_tile', tile_id: target.tileId });
      }
    } catch { finish(navigationErrors.navigation_failed); }
  });
}
