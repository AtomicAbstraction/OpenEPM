import { useEffect, useState } from "react";
import { request } from "./api";
import type { Scope } from "./types";

const PAGE_BYTES = 64 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

type ImpactPage = {
  buildId: string;
  section: string;
  encoding: string;
  offset: number;
  totalBytes: number;
  chunkBase64: string;
  nextCursor: string | null;
  sourceDigest: string;
  sectionDigest: string;
  planDigest: string;
};

/** Transport pages form one document, not independently displayable results. */
export async function readPythonTestImpact(
  scope: Scope,
  buildId: string,
  sourceDigest: string,
  signal: AbortSignal,
): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let offset = 0;
  let identity: string | undefined;
  do {
    signal.throwIfAborted();
    const { result: page }: { result: ImpactPage } = await request<{
      result: ImpactPage;
    }>(
      "/api/python-build",
      {
        workspaceId: scope.workspaceId,
        applicationId: scope.applicationId,
        action: "artifact",
        buildId,
        section: "Impact",
        cursor,
      },
      signal,
    );
    signal.throwIfAborted();
    if (
      !page ||
      page.buildId !== buildId ||
      page.section !== "Impact" ||
      page.encoding !== "base64" ||
      page.sourceDigest !== sourceDigest ||
      !digest(page.sectionDigest) ||
      !digest(page.planDigest) ||
      page.offset !== offset ||
      !Number.isSafeInteger(page.totalBytes) ||
      page.totalBytes <= 0 ||
      typeof page.chunkBase64 !== "string" ||
      page.chunkBase64.length > 4 * Math.ceil(PAGE_BYTES / 3) ||
      (page.nextCursor !== null &&
        (typeof page.nextCursor !== "string" ||
          !page.nextCursor ||
          page.nextCursor.length > 4096))
    )
      throw new Error(
        "The test result could not be read consistently. Retry loading it.",
      );
    if (page.totalBytes > MAX_BYTES)
      throw new Error(
        "This test result exceeds the 16 MiB display limit. Read the result through the application API.",
      );
    const pageIdentity = JSON.stringify([
      page.totalBytes,
      page.sectionDigest,
      page.planDigest,
    ]);
    if (identity !== undefined && identity !== pageIdentity)
      throw new Error(
        "The test result changed while loading. Retry loading it.",
      );
    identity = pageIdentity;
    const bytes = Uint8Array.from(atob(page.chunkBase64), (value) =>
      value.charCodeAt(0),
    );
    if (bytes.length !== Math.min(PAGE_BYTES, page.totalBytes - offset))
      throw new Error("The test result is incomplete. Retry loading it.");
    offset += bytes.length;
    if (offset < page.totalBytes !== (page.nextCursor !== null))
      throw new Error("The test result is incomplete. Retry loading it.");
    if (page.nextCursor && seen.has(page.nextCursor))
      throw new Error(
        "Test result paging repeated a cursor. Retry loading it.",
      );
    if (page.nextCursor) seen.add(page.nextCursor);
    chunks.push(decoder.decode(bytes, { stream: page.nextCursor !== null }));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return chunks.join("");
}

export function usePythonTestImpact(
  scope: Scope,
  contextKey: string,
  buildId: string | null,
  sourceDigest: string,
) {
  const [retry, setRetry] = useState(0);
  const key = buildId
    ? JSON.stringify([
        scope.workspaceId,
        scope.applicationId,
        contextKey,
        buildId,
        sourceDigest,
        retry,
      ])
    : null;
  const [result, setResult] = useState<{
    key: string;
    text?: string;
    error?: string;
  } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!key || !buildId) return;
    const controller = new AbortController();
    void readPythonTestImpact(
      { workspaceId: scope.workspaceId, applicationId: scope.applicationId },
      buildId,
      sourceDigest,
      controller.signal,
    ).then(
      (text) => {
        if (!controller.signal.aborted) setResult({ key, text });
      },
      (reason) => {
        if (!controller.signal.aborted)
          setResult({
            key,
            error:
              reason instanceof Error
                ? reason.message
                : "Unable to load the test result.",
          });
      },
    );
    return () => controller.abort();
  }, [key, buildId, sourceDigest, scope.workspaceId, scope.applicationId]);
  const current = result?.key === key ? result : null;
  return {
    loading: key !== null && current === null,
    text: current?.text,
    error: current?.error,
    retry: () => setRetry((value) => value + 1),
  };
}
