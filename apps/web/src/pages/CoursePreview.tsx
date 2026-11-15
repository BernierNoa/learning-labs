import { useEffect, useId, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { Course } from '@learning-labs/contracts';
import { api } from '../api';
import { useAsync } from '../hooks';
import { ErrorBox, Loading } from '../ui';
import { CourseLessonReader, LessonText } from './CourseLessonReader';

type Activity = Course['modules'][number]['activities'][number];
type Exercise = Extract<Activity, { kind: 'quiz' | 'pratique' }>;
type QuizSeries = Extract<Activity, { kind: 'quiz_series' }>;

export function CoursePreview({ projectId, siteId, standalone = false }: { projectId: string; siteId: string; standalone?: boolean }) {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const { data, error } = useAsync(() => api.creationSite(projectId, siteId), [projectId, siteId]);
  const [selected, setSelected] = useState<string>();
  const [visited, setVisited] = useState<string[]>([]);
  const titleId = useId();
  const moduleId = useId();

  const requested = standalone ? params.get('module') : selected;
  const overview = standalone && !data?.plan.modules.some((item) => item.id === requested);
  useEffect(() => {
    if (overview) window.scrollTo(0, 0);
  }, [overview, data]);

  if (error) return <ErrorBox message={error} />;
  if (!data) return <Loading />;
  const { course, plan, version } = data;
  const current = plan.modules.find((item) => item.id === requested);
  const module = current ?? plan.modules[0]!;
  const Title = standalone ? 'h1' : 'h3';
  const SectionTitle = standalone ? 'h2' : 'h5';
  const ModuleTitle = standalone ? 'h1' : 'h4';
  const content = course.modules.find((item) => item.moduleId === module.id)!;

  function openModule(id: string) {
    if (standalone) setParams({ module: id });
    else setSelected(id);
    setVisited((previous) => previous.includes(id) ? previous : [...previous, id]);
    requestAnimationFrame(() => {
      const heading = document.getElementById(moduleId);
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'start' });
    });
  }

  if (overview) return <section className={`learning-course learning-course--${course.theme} course-overview`} aria-labelledby={titleId}>
    <header>
      <Title id={titleId}>{course.title}</Title>
      <p>{course.introduction}</p>
      <button className="btn" onClick={() => openModule(plan.modules[0]!.id)}>Commencer le parcours</button>
    </header>
    <h2>Les modules</h2>
    <ol className="course-catalog">
      {plan.modules.map((item) => <li key={item.id}>
        <Link to={`${pathname}?module=${encodeURIComponent(item.id)}`} onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openModule(item.id);
        }}>
          <h3>{item.title}</h3>
          {item.objective && <p>{item.objective}</p>}
        </Link>
      </li>)}
    </ol>
  </section>;

  return <section className={`learning-course learning-course--${course.theme}${standalone ? ' course-reader' : ''}`} aria-labelledby={standalone ? moduleId : titleId}>
    {!standalone && <header>
      <p className="muted small">Version {version}</p>
      <Title id={titleId}>{course.title}</Title>
      <p>{course.introduction}</p>
    </header>}
    <div className="course-body">
      <nav aria-label="Modules du parcours">
        {standalone && <Link to={pathname} className="course-index-link">← Tous les modules</Link>}
        <ul>
          {plan.modules.map((item) => <li key={item.id}>
            <button type="button" className="course-module" aria-current={item.id === module.id ? 'true' : undefined}
              onClick={() => openModule(item.id)}>{item.title}</button>
          </li>)}
        </ul>
      </nav>
      <article key={module.id} className="stack">
        <ModuleTitle id={moduleId} tabIndex={-1}>{module.title}</ModuleTitle>
        {module.objective && <p className="course-objective"><LessonText text={module.objective} /></p>}
        {standalone && <nav className="course-section-links" aria-label="Dans ce module">
          <a href={`#${moduleId}-lecons`}>Leçons</a>
          {module.activities.length > 0 && <a href={`#${moduleId}-activites`}>Activités</a>}
          <a href={`#${moduleId}-memo`}>À retenir</a>
        </nav>}
        <div id={`${moduleId}-lecons`} className="course-sections">
        {standalone ? <CourseLessonReader lessons={content.lessons}
          nextSection={`${moduleId}-${module.activities.length ? 'activites' : 'memo'}`} /> :
          content.lessons.map((lesson, index) => <section key={index} className="course-lesson">
          <SectionTitle>{lesson.title}</SectionTitle>
          {lesson.paragraphs.map((paragraph, paragraphIndex) => <p key={paragraphIndex}><LessonText text={paragraph} /></p>)}
        </section>)}
        </div>
        <div id={`${moduleId}-activites`} className="course-sections">
        {module.activities.map((planned) => {
          const activity = content.activities.find((item) => item.activityId === planned.id)!;
          if (activity.kind === 'quiz_series') return <CourseQuizSeries key={activity.activityId} quiz={activity}
            modules={plan.modules} openModule={openModule} />;
          return activity.kind === 'lecture' ? <section key={activity.activityId} className="course-lesson">
            <SectionTitle>{activity.title}</SectionTitle>
            {activity.paragraphs.map((paragraph, index) => <p key={index}><LessonText text={paragraph} /></p>)}
          </section> : <CourseExercise key={activity.activityId} exercise={activity} />;
        })}
        </div>
        <section id={`${moduleId}-memo`} className="course-lesson course-recap"><SectionTitle>À retenir</SectionTitle><p><LessonText text={content.recap} /></p></section>
        {plan.modules.length > 1 && <div className="course-next">
          <span className="muted small">{new Set(standalone ? [...visited, module.id] : [...visited, module.id, plan.modules[0]!.id]).size} / {plan.modules.length} modules consultés</span>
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
