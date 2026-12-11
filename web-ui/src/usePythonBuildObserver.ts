import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { request } from "./api";
import type { Scope } from "./types";
import { buildIsPending } from "./python-authoring";
import type { PythonBuildStatus } from "./python-authoring";
import { useTransferStatusObserver } from "./useTransferStatusObserver";

export type PythonBuildObservation = {
  build: PythonBuildStatus;
  contextKey: string;
};

/** Follow the exact visible build. Validation and ImpactTest never become Plan authority. */
export function usePythonBuildObserver(
  scope: Scope | undefined,
  contextKey: string,
  observation: PythonBuildObservation | null,
  purpose: "Validation" | "ImpactTest",
  onChange: Dispatch<SetStateAction<PythonBuildObservation | null>>,
  sourceProgramId?: string | null,
  visible = true,
) {
  const key = JSON.stringify([
    scope?.workspaceId,
    scope?.applicationId,
    contextKey,
    observation?.contextKey,
    observation?.build.buildId,
    purpose,
    sourceProgramId,
    sourceProgramId === null,
  ]);
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const error = failure?.key === key ? failure.message : "";
  const current =
    observation?.contextKey === contextKey &&
    observation.build.purpose === purpose &&
    observation.build.current !== false;
  const observer = useTransferStatusObserver({
    contextKey: key,
    enabled: Boolean(
      visible &&
        scope &&
        sourceProgramId !== null &&
        observation &&
        current &&
        buildIsPending(observation.build) &&
        !error,
    ),
    paused: false,
    immediate: true,
    read: async (signal) => {
      if (!scope || !observation) return false;
      try {
        const build = sourceProgramId
          ? (
              await request<{
                result: { validation?: PythonBuildStatus | null };
              }>(
                "/api/python-program",
                {
                  workspaceId: scope.workspaceId,
                  applicationId: scope.applicationId,
                  program: {
                    languageVersion: 2,
                    function: "python.program.read",
                    arguments: { programId: sourceProgramId },
                  },
                },
                signal,
              )
            ).result.validation
          : (
              await request<{ result: PythonBuildStatus }>(
                "/api/python-build",
                {
                  workspaceId: scope.workspaceId,
                  applicationId: scope.applicationId,
                  action: "read",
                  buildId: observation.build.buildId,
                },
                signal,
              )
            ).result;
        if (signal.aborted) return false;
        if (
          !build ||
          build.buildId !== observation.build.buildId ||
          build.purpose !== purpose
        )
          throw new Error(
            "The worker returned a different build identity or purpose.",
          );
        // Direct build reads omit the source projection's ownership hint.
        // Preserve only a known hint for this exact build and authority context;
        // an explicit server value always wins, and unknown stays unknown.
        const observed =
          build.ownedByCaller === undefined &&
          observation.build.ownedByCaller !== undefined
            ? { ...build, ownedByCaller: observation.build.ownedByCaller }
            : build;
        onChange({ build: observed, contextKey: observation.contextKey });
        return build.current !== false && buildIsPending(build);
      } catch (reason) {
        if (!signal.aborted)
          setFailure({
            key,
            message:
              reason instanceof Error
                ? reason.message
                : "Unable to read build status.",
          });
        return false;
      }
    },
  });
  return {
    current,
    error,
    refresh: () => {
      observer.stop();
      setFailure(null);
      observer.resume();
    },
  };
}
