import { z } from "zod";

export const sourceKindSchema = z.enum(["feed", "hackernews"]);
export type SourceKind = z.infer<typeof sourceKindSchema>;

const sourceTitleSchema = z.string().trim().min(1, "Title is required").max(200);
const sourceUrlSchema = z
  .string()
  .trim()
  .max(2048, "URL is too long")
  .pipe(z.url({ protocol: /^https?$/, error: "URL must start with http:// or https://" }));

/** Client's view of a subscription row from `sources` (src/db/schema.ts). */
export const sourceSchema = z.object({
  id: z.number().int().positive(),
  kind: sourceKindSchema,
  title: z.string(),
  url: z.string().nullable(),
  enabled: z.boolean(),
  lastFetchedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type Source = z.infer<typeof sourceSchema>;

/** Body of GET /api/sources. */
export const sourcesResponseSchema = z.object({ sources: z.array(sourceSchema) });

/** Body of POST /api/sources and PATCH /api/sources/:id responses. */
export const sourceResponseSchema = z.object({ source: sourceSchema });

/** Body of POST /api/sources. */
export const createSourceRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("feed"),
    title: sourceTitleSchema,
    url: sourceUrlSchema,
  }),
  z.object({
    kind: z.literal("hackernews"),
    title: sourceTitleSchema,
  }),
]);
export type CreateSourceRequest = z.infer<typeof createSourceRequestSchema>;

/** Body of PATCH /api/sources/:id. At least one field must be provided. */
export const updateSourceRequestSchema = z
  .object({
    title: sourceTitleSchema.optional(),
    url: sourceUrlSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (data) => data.title !== undefined || data.url !== undefined || data.enabled !== undefined,
    {
      message: "At least one field must be provided",
    },
  );
export type UpdateSourceRequest = z.infer<typeof updateSourceRequestSchema>;
