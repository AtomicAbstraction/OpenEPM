import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

type Member = { member_id: string; name: string; status: string };
type Dimension = { dimension_id: string; name: string };

/** Select an exact coordinate within a completed scalar scan's constraints.
 * Opening it delegates to the existing current-cell reader and mutation editor.
 */
export function RawCellEntry({
  app,
  catalog,
  dimensions,
  metadataRevision,
  fixedMembers,
  disabled,
  loadMembers,
  onOpen,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  dimensions: Dimension[];
  metadataRevision: number;
  fixedMembers: Record<string, string>;
  disabled: boolean;
  loadMembers: (dimension: string, signal: AbortSignal) => Promise<Member[]>;
  onOpen: (
    coordinate: Record<string, string>,
    trigger: HTMLButtonElement,
    accepted: () => void,
  ) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useRef<AbortController | null>(null);
  const blocked = useRef(disabled);
  blocked.current = disabled;
  const currentOpen = useRef(onOpen);
  currentOpen.current = onOpen;
  const [pending, setPending] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const [members, setMembers] = useState<Record<string, Member[]>>({});
  const [coordinate, setCoordinate] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (choosing) heading.current?.focus();
  }, [choosing]);

  const complete = (
    value: Record<string, string>,
    available: Record<string, Member[]>,
  ) =>
    dimensions.length > 0 &&
    Object.keys(value).length === dimensions.length &&
    Object.entries(fixedMembers).every(
      ([id, member]) => value[id] === member,
    ) &&
    dimensions.every(({ dimension_id: id }) =>
      available[id]?.some(
        (member) =>
          member.member_id === value[id] && member.status === "Active",
      ),
    );

  function open(
    value: Record<string, string>,
    available: Record<string, Member[]>,
  ) {
    if (blocked.current || !trigger.current || !complete(value, available))
      return;
    currentOpen.current(value, trigger.current, () => {
      setChoosing(false);
      setPicker("");
    });
  }

  async function begin() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const available = Object.fromEntries(
        await Promise.all(
          dimensions.map(
            async (dimension) =>
              [
                dimension.dimension_id,
                (
                  await loadMembers(dimension.dimension_id, controller.signal)
                ).filter((member) => member.status === "Active"),
              ] as const,
          ),
        ),
      );
      if (controller.signal.aborted || blocked.current) return;
      const value = { ...fixedMembers };
      for (const dimension of dimensions) {
        const choices = available[dimension.dimension_id];
        if (
          !choices.length ||
          (value[dimension.dimension_id] &&
            !choices.some(
              (member) => member.member_id === value[dimension.dimension_id],
            ))
        )
          throw new Error(
            `${dimension.name} has no available member for this selection. Update the view before entering a value.`,
          );
        if (!value[dimension.dimension_id] && choices.length === 1)
          value[dimension.dimension_id] = choices[0].member_id;
      }
      if (
        Object.keys(fixedMembers).some(
          (id) =>
            !dimensions.some((dimension) => dimension.dimension_id === id),
        )
      )
        throw new Error(
          "The view no longer matches the current model. Reload it before entering a value.",
        );
      setMembers(available);
      setCoordinate(value);
      if (complete(value, available)) open(value, available);
      else setChoosing(true);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to load members for input.",
        );
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  function close() {
    setChoosing(false);
    setPicker("");
    trigger.current?.focus();
  }

  return (
    <div className="raw-cell-entry">
      <button
        type="button"
        className="primary"
        ref={trigger}
        disabled={disabled || pending}
        onClick={() => void begin()}
      >
        {pending ? "Loading input choices…" : "Enter value"}
      </button>
      {error && <p role="alert">{error}</p>}
      {choosing && (
        <section
          className="raw-cell-coordinate"
          aria-label="Choose input cell"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !picker) {
              event.stopPropagation();
              close();
            }
          }}
        >
          <header>
            <h3 tabIndex={-1} ref={heading}>
              Choose a cell
            </h3>
            <button type="button" onClick={close}>
              Cancel
            </button>
          </header>
          <dl>
            {dimensions.map((dimension) => {
              const id = dimension.dimension_id;
              const member = members[id]?.find(
                (item) => item.member_id === coordinate[id],
              );
              return (
                <div key={id}>
                  <dt>{dimension.name}</dt>
                  <dd>
                    {fixedMembers[id] ? (
                      member?.name || fixedMembers[id]
                    ) : (
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`Choose ${dimension.name}: ${member?.name || "not selected"}`}
                        onClick={() => setPicker(id)}
                      >
                        {member?.name || "Choose member"}
                      </button>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          <button
            type="button"
            className="primary"
            disabled={disabled || !complete(coordinate, members)}
            onClick={() => open(coordinate, members)}
          >
            Open input
          </button>
        </section>
      )}
      {picker && (
        <MemberSelectionDialog
          app={app}
          catalog={catalog}
          members={members[picker] || []}
          request={{
            dimensionId: picker,
            dimensionName:
              dimensions.find((dimension) => dimension.dimension_id === picker)
                ?.name || picker,
            metadataRevision,
            title: "Choose input member",
            cardinality: { kind: "exactly-one" },
            capability: {
              allowExplicitMembers: true,
              allowHierarchySelector: false,
              allowNamedMemberList: false,
              allowAttributeSelector: false,
              allowInlineExpression: false,
              allowExclusion: false,
              orderMatters: false,
            },
            initial: coordinate[picker]
              ? { kind: "member", memberId: coordinate[picker] }
              : null,
          }}
          onCancel={() => setPicker("")}
          onApply={(result) => {
            if (result.include.kind !== "member" || blocked.current) return;
            setCoordinate((current) => ({
              ...current,
              [picker]:
                result.include.kind === "member" ? result.include.memberId : "",
            }));
            setPicker("");
          }}
        />
      )}
    </div>
  );
}
