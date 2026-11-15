export const id = '0005_approved_learning_plan';

export const sql = `
ALTER TABLE learning_creation ADD COLUMN approved_plan_version INTEGER;
`;
