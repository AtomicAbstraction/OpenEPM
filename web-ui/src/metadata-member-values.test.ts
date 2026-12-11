import { expect, it, vi } from "vitest";
import { readMemberValuesForIds } from "./metadata-member-values";

const context = "a".repeat(64);
const member = (id: string, values: Record<string, unknown> = {}) => ({
  member_id: id,
  name: `Member ${id}`,
  status: "Active",
  custom_values: values,
});
const page = (rows = [member("A")]) => ({
  rows,
  dimensionId: "Account",
  metadataRevision: 7,
  readContext: context,
  nextAfterMemberId: null as string | null,
  nextPageToken: null as string | null,
});
const options = () => ({
  dimensionId: "Account",
  memberIds: ["A"],
  metadataRevision: 7,
  readContext: context,
  signal: new AbortController().signal,
});

it("keeps exact IDs and typed presence through a byte-shortened continuation", async () => {
  const members = [
    member("A", { Empty: "", Zero: "0.00000000", Flag: false }),
    member("B"),
  ];
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      ...page([members[0]]),
      nextAfterMemberId: "A",
      nextPageToken: "opaque-original",
    })
    .mockResolvedValueOnce(page([members[1]]));
  const result = await readMemberValuesForIds({
    ...options(),
    memberIds: ["B", "A"],
    readPage: read,
  });
  expect([...result.keys()]).toEqual(["A", "B"]);
  expect(result.get("A")?.custom_values).toEqual({
    Empty: "",
    Zero: "0.00000000",
    Flag: false,
  });
  expect(Object.hasOwn(result.get("B")!.custom_values, "Empty")).toBe(false);
  expect(read.mock.calls.map(([args]) => args)).toEqual([
    {
      dimension: "Account",
      memberIds: ["B", "A"],
      limit: 2,
      expectedMetadataRevision: 7,
    },
    {
      dimension: "Account",
      memberIds: ["B", "A"],
      limit: 2,
      afterMemberId: "A",
      expectedMetadataRevision: 7,
      expectedPageToken: "opaque-original",
    },
  ]);
});

it.each(["basic", "omitted", "null", "array", "unrequested", "missing"])(
  "refuses %s data instead of exposing an editable blank",
  async (kind) => {
    let response: unknown = page();
    if (kind === "basic") response = { ...page(), view: "basic" };
    if (kind === "omitted")
      response = page([
        { member_id: "A", name: "A", status: "Active" } as ReturnType<
          typeof member
        >,
      ]);
    if (kind === "null")
      response = page([
        member("A", null as unknown as Record<string, unknown>),
      ]);
    if (kind === "array")
      response = page([member("A", [] as unknown as Record<string, unknown>)]);
    if (kind === "unrequested") response = page([member("B")]);
    if (kind === "missing") response = page([]);
    await expect(
      readMemberValuesForIds({
        ...options(),
        readPage: vi.fn().mockResolvedValue(response),
      }),
    ).rejects.toThrow(/current member values|current model/);
  },
);

it.each([
  "revision",
  "context",
  "dimension",
  "missing dimension",
  "missing context",
])("refuses a changed %s before following another page", async (kind) => {
  const response: Record<string, unknown> = {
    ...page(),
    nextAfterMemberId: "A",
  };
  if (kind === "revision") response.metadataRevision = 8;
  if (kind === "context") response.readContext = "b".repeat(64);
  if (kind === "dimension") response.dimensionId = "Entity";
  if (kind === "missing dimension") delete response.dimensionId;
  if (kind === "missing context") delete response.readContext;
  const read = vi.fn().mockResolvedValue(response);
  await expect(
    readMemberValuesForIds({ ...options(), readPage: read }),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

it("stops an obsolete read before another continuation and publishes no partial page", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return { ...page(), nextAfterMemberId: "A" };
  });
  await expect(
    readMemberValuesForIds({
      ...options(),
      signal: controller.signal,
      readPage: read,
    }),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

it("rejects duplicate row identity across pages even when the requested count matches", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ...page(), nextAfterMemberId: "A" })
    .mockResolvedValueOnce(page());
  await expect(
    readMemberValuesForIds({
      ...options(),
      memberIds: ["A", "B"],
      readPage: read,
    }),
  ).rejects.toThrow("repeated a row");
});

it("does not request values for an empty display", async () => {
  const read = vi.fn();
  expect(
    await readMemberValuesForIds({
      ...options(),
      memberIds: [],
      readPage: read,
    }),
  ).toEqual(new Map());
  expect(read).not.toHaveBeenCalled();
});
