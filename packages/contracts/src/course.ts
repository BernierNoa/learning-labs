import { z } from 'zod';

const title = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(5000);
const id = z.string().trim().min(1).max(100);
const paragraphs = z.array(text).min(1).max(20);
const prompt = {
  activityId: id,
  title,
  prompt: text,
  hints: z.array(text).max(5).default([]),
  explanation: text,
};

const activity = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('lecture'), activityId: id, title, paragraphs }),
  z.object({ kind: z.literal('quiz'), ...prompt, choices: z.array(title).min(2).max(8), correctIndex: z.number().int().min(0) }),
  z.object({ kind: z.literal('pratique'), ...prompt, criteria: z.array(text).min(1).max(10) }),
]);

export const courseSchema = z.object({
  title,
  introduction: text,
  theme: z.enum(['sauge', 'bleu', 'ambre']).default('sauge'),
  modules: z.array(z.object({
    moduleId: id,
    lessons: z.array(z.object({ title, paragraphs })).min(1).max(20),
    activities: z.array(activity).max(100),
    recap: text,
  })).min(1).max(200),
}).superRefine((course, ctx) => {
  const modules = new Set<string>();
  for (const [moduleIndex, module] of course.modules.entries()) {
    const path = ['modules', moduleIndex];
    if (modules.has(module.moduleId)) ctx.addIssue({ code: 'custom', path, message: 'Module en double' });
    modules.add(module.moduleId);
    const activities = new Set<string>();
    for (const [index, item] of module.activities.entries()) {
      if (activities.has(item.activityId)) ctx.addIssue({ code: 'custom', path: [...path, 'activities', index], message: 'Activité en double' });
      activities.add(item.activityId);
      if (item.kind === 'quiz' && (item.correctIndex >= item.choices.length || new Set(item.choices).size !== item.choices.length)) {
        ctx.addIssue({ code: 'custom', path: [...path, 'activities', index], message: 'Réponse ou choix de quiz invalides' });
      }
    }
  }
});

export type Course = z.infer<typeof courseSchema>;
