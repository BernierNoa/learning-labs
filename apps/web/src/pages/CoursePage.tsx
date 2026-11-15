import { Link } from 'react-router-dom';
import { CoursePreview } from './CoursePreview';

export function CoursePage({ projectId, siteId }: { projectId: string; siteId: string }) {
  const project = `/projets/${projectId}`;
  return <>
    <a className="skip" href="#contenu">Aller au cours</a>
    <header className="course-topbar">
      <Link to={`${project}/creation`}>← Retour au projet</Link>
      <Link to={`${project}/cours/${siteId}`}>Sommaire du cours</Link>
    </header>
    <main id="contenu" className="course-page">
      <CoursePreview projectId={projectId} siteId={siteId} standalone />
    </main>
  </>;
}
