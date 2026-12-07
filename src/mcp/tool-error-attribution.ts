/**
 * Internal provenance for a guarded tool error.
 *
 * Tool error results are public: `content` is a human-readable line and
 * `structuredContent` only carries details for the tools whose schemas model an
 * error. A workflow step invoker still needs the code and whether the guard
 * proved the operation never dispatched. This side channel carries both without
 * changing the public result. It is keyed on the exact result object, so it adds
 * no fields that a client or a JSON parser could observe.
 */
export type ToolErrorExecution = "rejected_before_execution" | "after_dispatch";

export type ToolErrorAttribution = {
  code: string;
  execution: ToolErrorExecution;
};

const ATTRIBUTIONS = new WeakMap<object, ToolErrorAttribution>();

/** Records the internal code and dispatch classification for one result. */
export function attributeToolError(
  result: object,
  code: string,
  execution: ToolErrorExecution
): void {
  ATTRIBUTIONS.set(result, { code, execution });
}

/** Reads the internal attribution for a result, if it recorded one. */
export function toolErrorAttribution(result: unknown): ToolErrorAttribution | null {
  if (!result || typeof result !== "object") return null;
  return ATTRIBUTIONS.get(result as object) ?? null;
}
