import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import {
  currentApplicationSchedule,
  scheduleReadBody,
} from "./application-schedule";
import type { ReferenceHandoff } from "./reference-handoff";
import type { ApplicationCatalog, Scope } from "./types";

/** The origin is navigation context, never authority or a historical run binding. */
export function ScheduleReturnBar({
  scope: { workspaceId, applicationId },
  catalog,
  scheduleId,
  taskId,
  onReturn,
  onRefreshCatalog,
}: {
  scope: Scope;
  catalog: ApplicationCatalog;
  scheduleId: string;
  taskId: string;
  onReturn: (reference: ReferenceHandoff) => void;
  onRefreshCatalog?: (signal?: AbortSignal) => Promise<ApplicationCatalog>;
}) {
  const scope = { workspaceId, applicationId };
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const canRead = Boolean(catalog.functions["schedule.read"]);
  async function open() {
    if (pending.current || !canRead) return;
    const controller = new AbortController();
    pending.current = controller;
    setOpening(true);
    setError("");
    try {
      await onRefreshCatalog?.(controller.signal);
      if (controller.signal.aborted) return;
      const response = await request<{ result: unknown }>(
        "/api/application-schedule",
        scheduleReadBody(scope, scheduleId),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const current = currentApplicationSchedule(response.result, scheduleId);
      onReturn({
        format: "openepm.reference-handoff/v1",
        scope,
        origin: { kind: "task", taskId },
        target: {
          kind: "definition",
          artifactKind: "ApplicationSchedule",
          artifactId: scheduleId,
        },
        observed: {
          stateToken: current.stateToken,
          definitionDigest: current.definitionDigest,
        },
        returnTo: null,
        pendingOperation: null,
      });
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to open this schedule.",
        );
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setOpening(false);
    }
  }
  return (
    <section
      className="workflow-return workflow-origin"
      aria-label="Originating schedule"
    >
      <span className="workflow-origin-label">
        <strong>{scheduleId}</strong>
        <span>Opened from scheduled runs</span>
        {!canRead && <span>Schedule access is unavailable.</span>}
        {error && (
          <span role="alert">The schedule could not be opened. {error}</span>
        )}
      </span>
      <button
        type="button"
        disabled={!canRead || opening}
        onClick={() => void open()}
      >
        {opening
          ? "Opening schedule…"
          : error
            ? "Retry return to scheduled runs"
            : "Return to scheduled runs"}
      </button>
    </section>
  );
}
