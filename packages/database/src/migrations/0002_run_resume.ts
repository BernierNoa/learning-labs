export const id = '0002_run_resume';
export const sql = `
ALTER TABLE runs ADD COLUMN resume_count INTEGER NOT NULL DEFAULT 0;
`;
