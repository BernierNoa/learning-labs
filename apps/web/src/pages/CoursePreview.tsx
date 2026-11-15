import { useId, useState } from 'react';
import type { Course } from '@learning-labs/contracts';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ErrorBox, Loading } from '../ui';

type Activity = Course['modules'][number]['activities'][number];
type Exercise = Extract<Activity, { kind: 'quiz' | 'pratique' }>;
type QuizSeries = Extract<Activity, { kind: 'quiz_series' }>;

export function CoursePreview({ projectId, siteId }: { projectId: string; siteId: string }) {
  const { data, error } = useAsync(() => api.creationSite(projectId, siteId), [projectId, siteId]);
  const [selected, setSelected] = useState<string>();
  const [visited, setVisited] = useState<string[]>([]);
  const titleId = useId();
  const moduleId = useId();

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Loading />;
  const { course, plan, version } = data;
  const module = plan.modules.find((item) => item.id === selected) ?? plan.modules[0]!;
  const content = course.modules.find((item) => item.moduleId === module.id)!;

  function openModule(id: string) {
    setSelected(id);
    setVisited((previous) => previous.includes(id) ? previous : [...previous, id]);
    requestAnimationFrame(() => document.getElementById(moduleId)?.focus());
  }

  return <section className={`learning-course learning-course--${course.theme}`} aria-labelledby={titleId}>
    <header>
      <p className="muted small">Version {version}</p>
      <h3 id={titleId}>{course.title}</h3>
      <p>{course.introduction}</p>
    </header>
    <div className="course-body">
      <nav aria-label="Modules du parcours">
        <ul>
          {plan.modules.map((item) => <li key={item.id}>
            <button type="button" className="course-module" aria-current={item.id === module.id ? 'true' : undefined}
              onClick={() => openModule(item.id)}>{item.title}</button>
          </li>)}
        </ul>
      </nav>
      <article key={module.id} className="stack">
        <h4 id={moduleId} tabIndex={-1}>{module.title}</h4>
        {module.objective && <p>{module.objective}</p>}
        {content.lessons.map((lesson, index) => <section key={index} className="course-lesson">
          <h5>{lesson.title}</h5>
          {lesson.paragraphs.map((paragraph, paragraphIndex) => <p key={paragraphIndex}>{paragraph}</p>)}
        </section>)}
        {module.activities.map((planned) => {
          const activity = content.activities.find((item) => item.activityId === planned.id)!;
          if (activity.kind === 'quiz_series') return <CourseQuizSeries key={activity.activityId} quiz={activity}
            modules={plan.modules} openModule={openModule} />;
          return activity.kind === 'lecture' ? <section key={activity.activityId} className="course-lesson">
            <h5>{activity.title}</h5>
            {activity.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          </section> : <CourseExercise key={activity.activityId} exercise={activity} />;
        })}
        <section className="course-lesson"><h5>À retenir</h5><p>{content.recap}</p></section>
        {plan.modules.length > 1 && <div className="course-next">
          <span className="muted small">{new Set([...visited, module.id, plan.modules[0]!.id]).size} / {plan.modules.length} modules consultés</span>
          {plan.modules[plan.modules.indexOf(module) + 1] && <button className="btn secondary"
            onClick={() => openModule(plan.modules[plan.modules.indexOf(module) + 1]!.id)}>Module suivant</button>}
        </div>}
      </article>
    </div>
  </section>;
}

function CourseQuizSeries({ quiz, modules, openModule }: {
  quiz: QuizSeries;
  modules: { id: string; title: string }[];
  openModule: (id: string) => void;
}) {
  const [answers, setAnswers] = useState<Record<number, boolean>>({});
  const completed = Object.keys(answers).length;
  const correct = Object.values(answers).filter(Boolean).length;
  const review = new Set(quiz.questions.flatMap((question, index) =>
    answers[index] === false && question.reviewModuleId ? [question.reviewModuleId] : []));
  function record(index: number, result: boolean | null) {
    setAnswers((current) => {
      const next = { ...current };
      if (result === null) delete next[index];
      else next[index] = result;
      return next;
    });
  }

  return <section className="stack">
    <h5>{quiz.title}</h5>
    <p role="status">{completed} / {quiz.questions.length} questions corrigées</p>
    {quiz.questions.map((question, index) => <CourseExercise key={index}
      exercise={{ ...question, kind: 'quiz', activityId: quiz.activityId, title: `Question ${index + 1}` }}
      onCheck={(result) => record(index, result)} />)}
    {completed === quiz.questions.length && <div className="course-answer">
      <strong>Bilan · {correct} / {quiz.questions.length} bonnes réponses</strong>
      {review.size > 0 && <>
        <p>Modules à revoir</p>
        <ul>{modules.filter((module) => review.has(module.id)).map((module) => <li key={module.id}>
          <button type="button" className="btn secondary sm" onClick={() => openModule(module.id)}>{module.title}</button>
        </li>)}</ul>
      </>}
    </div>}
  </section>;
}

function CourseExercise({ exercise, onCheck }: { exercise: Exercise; onCheck?: (result: boolean | null) => void }) {
  const id = useId();
  const [answer, setAnswer] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [hintCount, setHintCount] = useState(0);
  const [checked, setChecked] = useState(false);
  const canCheck = exercise.kind === 'quiz' ? answer !== null : draft.trim().length > 0;

  function retry() {
    setAnswer(null);
    setDraft('');
    setHintCount(0);
    setChecked(false);
    onCheck?.(null);
  }

  return <form className="course-exercise stack" onSubmit={(event) => {
    event.preventDefault();
    if (!canCheck || checked) return;
    setChecked(true);
    if (exercise.kind === 'quiz') onCheck?.(answer === exercise.correctIndex);
  }}>
    <h5>{exercise.title}</h5>
    {exercise.kind === 'quiz' ? <fieldset disabled={checked}>
      <legend>{exercise.prompt}</legend>
      <div className="stack">
        {exercise.choices.map((choice, index) => <label className="course-option" key={choice}>
          <input type="radio" name={id} checked={answer === index} onChange={() => setAnswer(index)} />
          <span>{choice}</span>
        </label>)}
      </div>
    </fieldset> : <>
      <label htmlFor={id}>{exercise.prompt}</label>
      <textarea id={id} value={draft} maxLength={4000} readOnly={checked} onChange={(event) => setDraft(event.target.value)} />
    </>}
    {hintCount > 0 && <ol className="course-hints">{exercise.hints.slice(0, hintCount).map((hint, index) => <li key={index}>{hint}</li>)}</ol>}
    {checked && <div className="course-answer" role="status">
      {exercise.kind === 'quiz' ? <>
        <strong>{answer === exercise.correctIndex ? 'Bonne réponse' : 'À revoir'}</strong>
        {answer !== exercise.correctIndex && <p>Réponse attendue · {exercise.choices[exercise.correctIndex]}</p>}
      </> : <>
        <strong>Critères d’auto-évaluation</strong>
        <ul>{exercise.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
      </>}
      <p>{exercise.explanation}</p>
    </div>}
    <div className="plan-actions">
      {checked ? <button type="button" className="btn secondary" onClick={retry}>Réessayer</button> : <>
        <button type="submit" className="btn" disabled={!canCheck}>{exercise.kind === 'quiz' ? 'Vérifier ma réponse' : 'Voir le corrigé'}</button>
        {hintCount < exercise.hints.length && <button type="button" className="btn secondary" onClick={() => setHintCount(hintCount + 1)}>
          {hintCount === 0 ? 'Voir un indice' : 'Indice suivant'}
        </button>}
      </>}
    </div>
  </form>;
}
