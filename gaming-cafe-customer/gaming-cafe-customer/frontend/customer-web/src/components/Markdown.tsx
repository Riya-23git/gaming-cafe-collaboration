import { parseMarkdown } from '../lib/format.js';
import { Inline } from './Inline.js';

/** Safe rendering of cafe-written long text: no raw HTML is ever injected. */
export function Markdown({ source, className = 'prose-site' }: { source: string; className?: string }) {
  return (
    <div className={className}>
      {parseMarkdown(source).map((b, i) => {
        if (b.type === 'h2') return <h2 key={i}><Inline text={b.items[0]!} /></h2>;
        if (b.type === 'h3') return <h3 key={i}><Inline text={b.items[0]!} /></h3>;
        if (b.type === 'p') return <p key={i}><Inline text={b.items[0]!} /></p>;
        const L = b.type;
        return <L key={i}>{b.items.map((it, j) => <li key={j}><Inline text={it} /></li>)}</L>;
      })}
    </div>
  );
}
