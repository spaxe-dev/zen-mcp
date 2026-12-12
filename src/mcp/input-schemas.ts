import { z } from "zod";

/**
 * The field names are the whole contract; the tool descriptions list the
 * strategies, so per-field prose would only repeat them in every definition.
 */
export const pageTargetInputSchema = z
  .object({
    ref: z.string().max(20).optional(),
    role: z.string().max(200).optional(),
    name: z.string().max(200).optional(),
    text: z.string().max(500).optional(),
    label: z.string().max(200).optional(),
    placeholder: z.string().max(200).optional(),
    selector: z.string().max(500).optional(),
    match: z.enum(["exact", "contains"]).optional(),
  })
  .optional()
  .describe(
    "One strategy per call; do not combine with top-level ref/selector. " +
      "Ambiguous matches are refused with candidates."
  );

export const pageTargetShortcutRef = z
  .string()
  .max(20)
  .regex(/^(?:f[0-9]+(?:\.[0-9]+){0,2}-)?e[0-9]{1,4}$/)
  .optional()
  .describe("Shortcut for target.ref.");

export const pageTargetShortcutSelector = z
  .string()
  .max(500)
  .optional()
  .describe("Shortcut for target.selector.");
