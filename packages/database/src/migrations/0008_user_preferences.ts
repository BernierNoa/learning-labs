export const id = '0008_user_preferences';
export const sql = `
-- Préférences d'apprentissage de l'utilisateur, réutilisées pour tous ses projets (le fond du projet — objectif, niveau, difficultés, échéance — reste par projet).
CREATE TABLE user_learning_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Reprise de l'existant : préférences du profil modifié en dernier par chaque utilisateur.
INSERT INTO user_learning_preferences (user_id, data, updated_at)
SELECT p.owner_id,
  json_object('weeklyMinutes', json_extract(lp.data, '$.weeklyMinutes'), 'analogyInterests', json(COALESCE(json_extract(lp.data, '$.analogyInterests'), '[]')),
    'explanationStyles', json(COALESCE(json_extract(lp.data, '$.explanationStyles'), '[]')), 'tone', json_extract(lp.data, '$.tone'),
    'density', json_extract(lp.data, '$.density'), 'visualPreferences', json_extract(lp.data, '$.visualPreferences'),
    'assessmentMode', json_extract(lp.data, '$.assessmentMode'), 'progressionMode', json_extract(lp.data, '$.progressionMode')),
  lp.updated_at
FROM learning_profiles lp JOIN projects p ON p.id = lp.project_id
WHERE lp.updated_at = (SELECT max(l2.updated_at) FROM learning_profiles l2 JOIN projects p2 ON p2.id = l2.project_id WHERE p2.owner_id = p.owner_id)
GROUP BY p.owner_id;
`;
