import { Fragment, type ReactNode } from 'react';

/** Renders **bold** and [text](https://url or /path) inside a line of trusted-but-escaped text. */
export function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(((?:https:\/\/|\/(?!\/))[^\s)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(<Fragment key={i++}>{text.slice(last, m.index)}</Fragment>);
    if (m[1]) out.push(<strong key={i++}>{m[1]}</strong>);
    else out.push(<a key={i++} href={m[3]} {...(m[3]!.startsWith('http') ? { rel: 'noopener nofollow', target: '_blank' } : {})}>{m[2]}</a>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(<Fragment key={i++}>{text.slice(last)}</Fragment>);
  return <>{out}</>;
}
