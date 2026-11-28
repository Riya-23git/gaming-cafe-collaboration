/**
 * Heading in the "CAFE MENU" style: bold uppercase, white, with the last word in a cyan-to-pink gradient
 * (a one-word title is all gradient). Used for Games, Pricing, Contact and the Cafe Menu.
 */
export function GradTitle({ text, as: Tag = 'h2', id, className = '' }: { text: string; as?: 'h1' | 'h2' | 'h3'; id?: string; className?: string }) {
  const words = text.trim().split(/\s+/);
  const last = words.pop() ?? '';
  return (
    <Tag id={id} className={`gt ${className}`}>
      {words.length > 0 && <>{words.join(' ')} </>}
      <span>{last}</span>
    </Tag>
  );
}
