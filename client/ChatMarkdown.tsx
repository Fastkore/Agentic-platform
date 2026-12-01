import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { parseFastkoreCardUri } from '../shared/fastkore-url';
import { hideAttachedOutputLinks } from './chat-markdown';
import { openFastkoreTarget, webViewHost } from './fastkore';

export const ChatMarkdown = memo(function ChatMarkdown({ text, origin, files, fastkoreInstallationId }: {
  text: string; origin: string; files?: readonly { name: string }[]; fastkoreInstallationId?: string;
}) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}
    rehypePlugins={files ? [[hideAttachedOutputLinks, { origin, files }]] : undefined}
    urlTransform={(url, key) => (key === 'href' && parseFastkoreCardUri(url)?.uri) || defaultUrlTransform(url)}
    components={{
      img: ({ alt }) => <span>[Изображение: {alt}]</span>,
      a: ({ href, children }) => {
        const target = parseFastkoreCardUri(href);
        if (!target) return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
        return fastkoreInstallationId
          ? <FastkoreCardLink key={fastkoreInstallationId + target.uri} installationId={fastkoreInstallationId} entityUri={target.uri}>{children}</FastkoreCardLink>
          : <span title={target.uri}>{children}</span>;
      },
    }}>{text}</ReactMarkdown></div>;
});

function FastkoreCardLink({ installationId, entityUri, children }: { installationId: string; entityUri: string; children: ReactNode }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function open() {
    if (request.current) return;
    const host = webViewHost();
    if (!host) { setError('Откройте чат в Fastkore.'); return; }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const message = await openFastkoreTarget(host, { installationId, entityUri }, controller.signal);
      if (!controller.signal.aborted) setError(message);
    } catch {
      if (!controller.signal.aborted) setError('Не удалось открыть карточку в Fastkore.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return <><button type="button" className="composer-status-link" title={entityUri} disabled={pending}
    onClick={() => void open()}>{children}</button>{error && <span className="message-note" role="status"> {error}</span>}</>;
}
