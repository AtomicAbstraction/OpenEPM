import { useEffect, useState } from "react";
import { readProgram } from "./api";
import {
  environmentAuthoringCompletions,
  type PythonEnvironmentBinding,
} from "./python-authoring";
import type { PythonCompletionDescriptor } from "./python-editor-contract";
import type { Scope } from "./types";

/** Own every response by current authority and the exact selected binding. */
export function usePythonEnvironmentGuidance(
  scope: Scope | null | undefined,
  contextKey: string,
  binding: PythonEnvironmentBinding | undefined,
  canRead: boolean,
  sourceGuidance: unknown,
) {
  const [suggestions, setSuggestions] = useState<{
    owner: string;
    values: PythonCompletionDescriptor[];
  } | null>(null);
  const owner = JSON.stringify([
    contextKey,
    scope?.workspaceId,
    scope?.applicationId,
    binding?.environmentId,
    binding?.environmentStateToken,
    canRead,
  ]);
  useEffect(() => {
    setSuggestions(null);
    if (!scope || !binding) return;
    if (sourceGuidance !== undefined) {
      try {
        setSuggestions({
          owner,
          values: environmentAuthoringCompletions(sourceGuidance, binding),
        });
      } catch {
        // Never substitute methods from a different environment or a static list.
      }
      return;
    }
    if (!canRead) return;
    const controller = new AbortController();
    void readProgram<unknown>(
      scope,
      "python.environment.authoring.read",
      {
        environmentId: binding.environmentId,
        environmentStateToken: binding.environmentStateToken,
      },
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted)
          setSuggestions({
            owner,
            values: environmentAuthoringCompletions(result, binding),
          });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSuggestions(null);
      });
    return () => controller.abort();
  }, [owner, sourceGuidance]);
  return suggestions?.owner === owner ? suggestions.values : [];
}
