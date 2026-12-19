import { z } from 'zod';

export const createRoomSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, 'Title must be at least 3 characters')
    .max(120, 'Title must be at most 120 characters'),
  jobRole: z
    .string()
    .trim()
    .min(2, 'Target job role must be at least 2 characters')
    .max(100, 'Target job role must be at most 100 characters'),
});

export const joinRoomSchema = z.object({
  inviteCode: z
    .string()
    .trim()
    .toUpperCase()
    .min(6, 'Invitation code is too short')
    .max(32, 'Invitation code is too long')
    .regex(/^[A-Z0-9-]+$/, 'Invitation code contains invalid characters'),
});

export const messagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const updatePreparationSchema = z
  .object({
    candidateExperienceLevel: z
      .enum(['', 'intern', 'junior', 'mid', 'senior', 'staff', 'lead'])
      .optional(),
    candidateSkills: z
      .array(z.string().trim().min(1).max(50))
      .max(30, 'Maximum 30 skills allowed')
      .optional(),
    candidateSummary: z
      .string()
      .trim()
      .max(1500, 'Professional summary must be at most 1500 characters')
      .optional(),
    jobDescription: z
      .string()
      .trim()
      .max(5000, 'Job description must be at most 5000 characters')
      .optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    'Provide at least one preparation field to update'
  );
