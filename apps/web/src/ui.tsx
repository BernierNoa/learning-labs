import type { ReactNode } from 'react';

export const Loading = ({ label = 'Chargement…' }: { label?: string }) => <p className="spinner" role="status">{label}</p>;
export const ErrorBox = ({ message }: { message: string }) => <div className="alert error" role="alert">{message}</div>;
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="empty"><h3>{title}</h3>{children && <p>{children}</p>}</div>
);
export const Field = ({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) => (
  <div className="field"><label htmlFor={id}>{label}</label>{children}{hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}</div>
);
export const NOT_CONFIGURED = 'Connecteur non configuré';
