import { z } from 'zod';

export const aiPermissionSchema = z.object({
  decision: z.enum(['grant', 'revoke']),
});

export const generateQuestionsSchema = z.object({
  requestedCount: z.coerce.number().int().min(10).max(15).default(12),
  difficulty: z.enum(['easy', 'medium', 'hard', 'mixed']).default('mixed'),
});

export const updateQuestionSchema = z
  .object({
    questionText: z.string().trim().min(12).max(600).optional(),
    category: z
      .enum(['technical', 'project-based', 'problem-solving', 'behavioral'])
      .optional(),
    difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
    relevantReference: z.string().trim().min(2).max(240).optional(),
    rationale: z.string().trim().min(8).max(500).optional(),
    expectedAnswerPoints: z.array(z.string().trim().min(1).max(300)).min(1).max(6).optional(),
    evaluationRubric: z.string().trim().min(10).max(600).optional(),
    followUpQuestions: z.array(z.string().trim().min(1).max(300)).max(5).optional(),
    status: z.enum(['pending', 'asked', 'skipped']).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, 'Provide at least one field to update');

export const reorderQuestionsSchema = z.object({
  orderedIds: z.array(z.string().trim().min(1)).min(1).max(30),
});
