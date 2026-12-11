import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import type { Scope } from "./types";
import {
  pythonOccurrenceBody,
  pythonOccurrenceListBody,
} from "./python-schedule-occurrences";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import {
  exactPythonOccurrence,
  exactPythonOccurrencePage,
  pythonOccurrencePending,
  type PythonOccurrence,
  type PythonOccurrencePage,
} from "./python-schedule-occurrences";

export type PythonOccurrenceSelection = { id: string };
type Page = PythonOccurrencePage & {
  key: string;
  history: boolean;
  error: string;
  busy: boolean;
  loaded: boolean;
};
type Detail = {
  key: string;
  selection: PythonOccurrenceSelection;
  occurrence: PythonOccurrence | null;
  error?: string;
};
const empty = (key: string): Page => ({
  key,
  occurrences: [],
  nextAfterOccurrenceId: null,
  history: false,
  error: "",
  busy: false,
  loaded: false,
});
const message = (reason: unknown, fallback: string) =>
  reason instanceof Error ? reason.message : fallback;

/** Current public reads only. Selection, navigation, effects and recovery belong to the workspace. */
export function usePythonScheduleOccurrences({
  scope,
  contextKey,
  enabled,
  visible,
  canList,
  canRead,
  selection,
}: {
  scope: Scope | undefined;
  contextKey: string;
  enabled: boolean;
  visible: boolean;
  canList: boolean;
  canRead: boolean;
  selection: PythonOccurrenceSelection | null;
}) {
  const key = JSON.stringify([contextKey, enabled, canList, canRead]);
  const [page, setPage] = useState<Page>(() => empty(key));
  const [detail, setDetail] = useState<Detail | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const currentPage =
    enabled && canList && page.key === key ? page : empty(key);
  const currentDetail =
    enabled &&
    visible &&
    canRead &&
    detail?.key === key &&
    detail.selection === selection
      ? detail
      : null;

  async function readPage(after: string | null, signal: AbortSignal) {
    const { result } = await request<{ result: PythonOccurrencePage }>(
      "/api/python-schedule",
      pythonOccurrenceListBody(scope!, after),
      signal,
    );
    return exactPythonOccurrencePage(result, after);
  }
  const listObserver = useTransferStatusObserver({
    contextKey: key,
    enabled: Boolean(
      scope &&
        enabled &&
        visible &&
        canList &&
        currentPage.loaded &&
        !currentPage.history &&
        !currentPage.error,
    ),
    paused: currentPage.busy,
    intervalMs: 15_000,
    read: async (signal) => {
      try {
        const result = await readPage(null, signal);
        if (signal.aborted) return false;
        setPage({ ...empty(key), ...result, loaded: true });
        return true;
      } catch (reason) {
        if (!signal.aborted)
          setPage({
            ...empty(key),
            error: message(reason, "Unable to read schedule runs"),
          });
        return false;
      }
    },
  });
  async function readList(next: boolean) {
    if (
      !scope ||
      !enabled ||
      !canList ||
      (next && !currentPage.nextAfterOccurrenceId)
    )
      return;
    listObserver.stop();
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    const previous = currentPage;
    setPage({ ...previous, busy: true, error: "" });
    try {
      const result = await readPage(
        next ? previous.nextAfterOccurrenceId : null,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        next &&
        result.occurrences.some((row) =>
          previous.occurrences.some(
            (old) => old.occurrence_id === row.occurrence_id,
          ),
        )
      )
        throw new Error(
          "The schedule run pages overlap. Read the latest runs again.",
        );
      setPage({
        ...empty(key),
        ...result,
        occurrences: next
          ? [...previous.occurrences, ...result.occurrences]
          : result.occurrences,
        history: next,
        loaded: true,
      });
      if (!next) listObserver.resume();
    } catch (reason) {
      if (!controller.signal.aborted)
        setPage({
          ...empty(key),
          error: message(reason, "Unable to read schedule runs"),
        });
    } finally {
      if (listRequest.current === controller) listRequest.current = null;
    }
  }
  useEffect(() => {
    setPage(empty(key));
    if (scope && enabled && canList) void readList(false);
    return () => {
      listRequest.current?.abort();
      listRequest.current = null;
    };
  }, [key]);

  async function readDetail(signal: AbortSignal) {
    if (!scope || !selection) return false;
    const identity = { key, selection };
    try {
      const { result } = await request<{
        result: { defined: boolean; occurrence: PythonOccurrence | null };
      }>(
        "/api/python-schedule",
        pythonOccurrenceBody(scope, "read", selection.id),
        signal,
      );
      if (signal.aborted) return false;
      const occurrence = exactPythonOccurrence(result, scope, selection.id);
      setDetail({ ...identity, occurrence });
      return pythonOccurrencePending(occurrence);
    } catch (reason) {
      if (!signal.aborted)
        setDetail({
          ...identity,
          occurrence: null,
          error: message(reason, "Unable to read occurrence"),
        });
      return false;
    }
  }
  useEffect(() => {
    setDetail(null);
    if (!scope || !enabled || !visible || !canRead || !selection) return;
    const controller = new AbortController();
    void readDetail(controller.signal);
    return () => controller.abort();
  }, [key, selection, visible]);
  useTransferStatusObserver({
    contextKey: JSON.stringify([key, selection]),
    enabled: Boolean(
      currentDetail?.occurrence &&
        pythonOccurrencePending(currentDetail.occurrence),
    ),
    paused: false,
    read: readDetail,
  });
  return { page: currentPage, detail: currentDetail, readList };
}
