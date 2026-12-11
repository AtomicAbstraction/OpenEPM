import { useEffect, useRef, useState } from "react";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

export type MemberParameterContext = {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  /** Exact definition/source identity, not just the field's name. */
  ownerKey: string;
};

/** A chooser belongs to one definition, input, application and current authority. */
export function useParameterSelection(
  context: MemberParameterContext,
  dimensionId: string,
  value: unknown,
  disabled: boolean | undefined,
  canChoose: boolean,
) {
  const { app, catalog } = context;
  const scope = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.accessContext,
    catalog.applicationAccess,
    context.ownerKey,
    dimensionId,
    catalog.revisions.metadata,
    catalog.revisions.security,
    catalog.revisions.policy,
    catalog.revisions.schemaEpoch,
    catalog.revisions.capability,
    [
      "metadata.member.select",
      "metadata.hierarchy.list",
      "metadata.member_list.list",
      "metadata.member_list.read",
      "metadata.member_list.evaluate",
    ].map((fn) => Boolean(catalog.functions[fn])),
  ]);
  const current = JSON.stringify([scope, value, Boolean(disabled), canChoose]);
  const latest = useRef(current);
  latest.current = current;
  const [opened, setOpened] = useState<{ context: string } | null>(null);
  const active = useRef<typeof opened>(null);
  const open = opened?.context === current && !disabled && canChoose;
  if (!open) active.current = null;
  useEffect(() => {
    active.current = null;
    setOpened(null);
  }, [current]);
  return {
    scope,
    open,
    begin() {
      if (disabled || !canChoose) return;
      const next = { context: current };
      active.current = next;
      setOpened(next);
    },
    finish() {
      if (!open || active.current !== opened || latest.current !== current)
        return false;
      active.current = null;
      setOpened(null);
      return true;
    },
  };
}
