import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImportDiagnostics } from "./ImportDiagnostics";

const id = "6".repeat(32);
const body = {
  workspaceId: "ws",
  applicationId: "app",
  program: {
    languageVersion: 2,
    function: "facts.transfer.import.diagnostics.read",
    arguments: { artifactId: id },
  },
};
const message = {
  severity: "error",
  code: "UNKNOWN_MEMBER",
  rowIndex: 2,
  field: "Account",
  coordinate: { Account: "Exact_Member_ID" },
  message: "A coordinate member cannot be resolved.",
};
const result = (diagnostics = [message], artifactId = id) => ({
  result: {
    artifactId,
    artifact: {
      contractVersion: "openepm-source-import-diagnostics-v1",
      omittedCount: 2,
      diagnostics,
    },
  },
});
const response = (value: unknown) => new Response(JSON.stringify(value));
afterEach(() => vi.unstubAllGlobals());

it("loads once, keeps exact locations searchable and bounds visible rows without changing the read", async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    response(
      result(
        Array.from({ length: 61 }, (_, index) => ({
          ...message,
          rowIndex: index + 1,
          coordinate: { Account: `member-${index + 1}` },
        })),
      ),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  render(<ImportDiagnostics requestBody={body} artifactId={id} automatic />);
  await screen.findByText("Messages 1–25 of 61 returned");
  expect(screen.getAllByRole("row")).toHaveLength(26);
  fireEvent.click(screen.getByRole("button", { name: "Next messages" }));
  expect(screen.getByText("Row 26")).toBeVisible();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find validation messages" }),
    { target: { value: "member-61" } },
  );
  expect(screen.getByText("Row 61")).toBeVisible();
  expect(screen.getByText("Messages 1–1 of 1 matching")).toBeVisible();
  fireEvent.click(screen.getByText("Message details"));
  expect(screen.getByText("member-61")).toBeVisible();
  expect(screen.getByText(/2 additional messages were omitted/)).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/source-load");
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual(body);
});

it("requires an explicit retry after failure and rejects a foreign artifact", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response(result([message], "7".repeat(32))))
    .mockResolvedValueOnce(response(result()));
  vi.stubGlobal("fetch", fetch);
  render(<ImportDiagnostics requestBody={body} artifactId={id} automatic />);
  await screen.findByRole("alert");
  expect(screen.queryByText(message.message)).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Retry validation messages" }),
  );
  await screen.findByText(message.message);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("withdraws old messages and ignores a late response after the owner changes", async () => {
  let release!: (value: Response) => void;
  let oldSignal: AbortSignal;
  const fetch = vi.fn((_url: unknown, init: RequestInit) => {
    if (JSON.parse(String(init.body)).applicationId === "app") {
      oldSignal = init.signal as AbortSignal;
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }
    return Promise.resolve(
      response(
        result([{ ...message, message: "Current application message" }]),
      ),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <ImportDiagnostics
      key="original"
      requestBody={body}
      artifactId={id}
      automatic
    />,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  view.rerender(
    <ImportDiagnostics
      key="new-context"
      requestBody={{ ...body, applicationId: "other" }}
      artifactId={id}
      automatic
    />,
  );
  await screen.findByText("Current application message");
  expect(oldSignal!.aborted).toBe(true);
  await act(async () => release(response(result())));
  expect(screen.queryByText(message.message)).not.toBeInTheDocument();
  expect(screen.getByText("Current application message")).toBeVisible();
  view.unmount();
  expect(
    screen.queryByRole("region", { name: "Validation messages" }),
  ).not.toBeInTheDocument();
});

it("keeps a clean preview's optional messages available without an automatic read", async () => {
  const fetch = vi.fn(async () => response(result([])));
  vi.stubGlobal("fetch", fetch);
  render(
    <ImportDiagnostics requestBody={body} artifactId={id} automatic={false} />,
  );
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Read validation diagnostics" }),
  );
  await screen.findByText("No validation messages were returned.");
  expect(fetch).toHaveBeenCalledTimes(1);
});
