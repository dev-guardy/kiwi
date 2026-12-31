import { type ReactNode, useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { useT } from '../i18n';

/** Code on lines of its own, as it was written, and a button that puts it on the clipboard. */
export function CodeBlock({ children }: { children: ReactNode }) {
  const t = useT();
  const code = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    copyText(code.current?.textContent?.replace(/\n$/, '') ?? '').then(
      () => setCopied(true),
      () => setCopied(false),
    );
  return (
    <div className="code-block">
      <pre ref={code}>{children}</pre>
      <button type="button" className="code-copy" onClick={copy}>
        {copied ? t('article.code.copied') : t('article.code.copy')}
      </button>
    </div>
  );
}
