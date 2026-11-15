import { z } from 'zod';

const title = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(5000);
const id = z.string().trim().min(1).max(100);
const paragraphs = z.array(text).min(1).max(20);
const question = z.object({
  prompt: text,
  hints: z.array(text).max(5).default([]),
  explanation: text,
  choices: z.array(title).min(2).max(8),
  correctIndex: z.number().int().min(0),
});

const activity = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('lecture'), activityId: id, title, paragraphs }),
  question.extend({ kind: z.literal('quiz'), activityId: id, title }),
  z.object({
    kind: z.literal('quiz_series'), activityId: id, title,
    questions: z.array(question.extend({ reviewModuleId: id.optional() })).min(2).max(100),
  }),
  z.object({
    kind: z.literal('pratique'), activityId: id, title, prompt: text, explanation: text,
    hints: z.array(text).max(5).default([]), criteria: z.array(text).min(1).max(10),
  }),
]);

function checkChoices(item: z.infer<typeof question>, ctx: z.RefinementCtx, path: (string | number)[]) {
  if (item.correctIndex >= item.choices.length || new Set(item.choices).size !== item.choices.length) {
    ctx.addIssue({ code: 'custom', path, message: 'Réponse ou choix de quiz invalides' });
  }
}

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
  const moduleIds = new Set(course.modules.map((module) => module.moduleId));
  const modules = new Set<string>();
  for (const [moduleIndex, module] of course.modules.entries()) {
    const path = ['modules', moduleIndex];
    if (modules.has(module.moduleId)) ctx.addIssue({ code: 'custom', path, message: 'Module en double' });
    modules.add(module.moduleId);
    const activities = new Set<string>();
    for (const [index, item] of module.activities.entries()) {
      if (activities.has(item.activityId)) ctx.addIssue({ code: 'custom', path: [...path, 'activities', index], message: 'Activité en double' });
      activities.add(item.activityId);
      const activityPath = [...path, 'activities', index];
      if (item.kind === 'quiz') checkChoices(item, ctx, activityPath);
      if (item.kind === 'quiz_series') {
        for (const [questionIndex, question] of item.questions.entries()) {
          const questionPath = [...activityPath, 'questions', questionIndex];
          checkChoices(question, ctx, questionPath);
          if (question.reviewModuleId && !moduleIds.has(question.reviewModuleId)) {
            ctx.addIssue({ code: 'custom', path: [...questionPath, 'reviewModuleId'], message: 'Module à revoir introuvable' });
          }
        }
      }
    }
  }
});

export type Course = z.infer<typeof courseSchema>;
