export const id = '0006_approved_learning_site';

export const sql = `
ALTER TABLE learning_creation ADD COLUMN approved_site_id TEXT REFERENCES site_versions(id);
`;
