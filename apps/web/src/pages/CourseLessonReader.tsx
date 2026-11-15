import { useId, useState } from 'react';
import type { Course } from '@learning-labs/contracts';

type Lesson = Course['modules'][number]['lessons'][number];

const callout = /^((?:Exemples?(?: d['’]abord)?|Analogie[^:\n]{0,40}|Règles? à retenir|À retenir|Idée clé|Piège(?: courant)?|Attention))\s*:\s*(.+)$/is;

export function LessonText({ text }: { text: string }) {
  const segments = text.split(/(`[^`\n]+`|<\?php\b[\s\S]*?\?>|<\/?[a-z][a-z\d]*\b[^<>\n]*>|\$[A-Za-z_]\w*(?:\[[^\]\n]*\])?)/g);
  return segments.map((segment, index) => index % 2 === 0 ? segment :
    <code key={index}>{segment.startsWith('`') ? segment.slice(1, -1) : segment}</code>);
}

export function CourseLessonReader({ lessons, nextSection }: { lessons: Lesson[]; nextSection: () => void }) {
  const [selected, setSelected] = useState(0);
  const id = useId();
  const lesson = lessons[selected]!;

  function open(index: number) {
    setSelected(index);
    requestAnimationFrame(() => {
      const title = document.getElementById(id);
      title?.focus({ preventScroll: true });
      title?.scrollIntoView({ block: 'start' });
    });
  }

  return <section className="lesson-reader" aria-labelledby={id}>
    {lessons.length > 1 && <div className="lesson-picker">
      <label htmlFor={`${id}-select`}>Leçon {selected + 1} sur {lessons.length}</label>
      <select id={`${id}-select`} value={selected} onChange={(event) => open(Number(event.target.value))}>
        {lessons.map((item, index) => <option key={index} value={index}>{item.title}</option>)}
      </select>
    </div>}
    <div className="lesson-paper">
      <h2 id={id} tabIndex={-1}>{lesson.title}</h2>
      <div className="lesson-prose">
        {lesson.paragraphs.map((paragraph, index) => {
          const marked = paragraph.match(callout);
          if (!marked) return <p key={index}><LessonText text={paragraph} /></p>;
          const [, label, content] = marked;
          const tone = /exemple/i.test(label!) ? 'example' : /analogie/i.test(label!) ? 'analogy' : 'note';
          return <div key={index} className={`lesson-callout lesson-callout--${tone}`}>
            <strong>{label}</strong>
            <p><LessonText text={content!} /></p>
          </div>;
        })}
      </div>
    </div>
    <div className="lesson-controls">
      {selected > 0 && <button className="btn secondary" onClick={() => open(selected - 1)}>← Leçon précédente</button>}
      {selected + 1 < lessons.length
        ? <button className="btn" onClick={() => open(selected + 1)}>Leçon suivante →</button>
        : <button className="btn" onClick={nextSection}>Continuer →</button>}
    </div>
  </section>;
}
