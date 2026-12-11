import { useEffect, useRef, useState } from "react";
import { canonicalJson, readProgram } from "./api";
import {
  activeFactDimensions,
  collectCapabilityDimensions,
  memberListArguments,
} from "./metadata-data";
import type { MetadataDimension, MetadataMember } from "./metadata-data";
import type { ApplicationSummary } from "./types";
import { ResourceAccessRoster } from "./ResourceAccessRoster";
import { CoordinateAccessDecision } from "./CoordinateAccessDecision";
export { explainAccess } from "./CoordinateAccessDecision";
type Person = {
  subjectId: string;
  displayName: string | null;
  username: string | null;
};
type MemberPage = {
  rows: MetadataMember[];
  nextAfterMemberId: string | null;
  metadataRevision: number;
  nextPageToken?: string | null;
};
type Props = {
  app: ApplicationSummary;
  revision: number;
  people: Person[];
  activePerson?: string;
  canReviewResource?: boolean;
  canExplainPerson?: boolean;
};
export function CoordinateAccessExplanation(props: Props) {
  return (
    <CurrentCoordinateAccess
      key={canonicalJson([
        props.app.workspaceId,
        props.app.applicationId,
        props.revision,
      ])}
      {...props}
    />
  );
}
function CurrentCoordinateAccess({
  app,
  revision,
  people,
  activePerson,
  canReviewResource = false,
  canExplainPerson = true,
}: Props) {
  const [dimensions, setDimensions] = useState<MetadataDimension[]>([]);
  const [coordinate, setCoordinate] = useState<Record<string, string>>({});
  const [memberNames, setMemberNames] = useState<Record<string, string>>({});
  const [axis, setAxis] = useState("");
  const [members, setMembers] = useState<MemberPage | null>(null);
  const [subjectChoice, setSubjectChoice] = useState({
    owner: activePerson,
    subject: activePerson || "",
  });
  const chosenSubject =
    subjectChoice.owner === activePerson
      ? subjectChoice.subject
      : activePerson || "";
  const person =
    canExplainPerson && people.some((p) => p.subjectId === chosenSubject)
      ? chosenSubject
      : "";
  const personName =
    people.find((p) => p.subjectId === person)?.displayName ||
    people.find((p) => p.subjectId === person)?.username ||
    person;
  const [action, setAction] = useState("facts.write");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    void showDimensions();
    return () => request.current?.abort();
  }, []);
  function reset() {
    request.current?.abort();
    setBusy(false);
    setError("");
  }
  function begin() {
    reset();
    const current = new AbortController();
    request.current = current;
    setBusy(true);
    return current;
  }
  async function showDimensions() {
    const current = begin();
    setDimensions([]);
    setCoordinate({});
    setMemberNames({});
    setAxis("");
    setMembers(null);
    try {
      const result = await collectCapabilityDimensions(async (args) => {
        const page = await readProgram<{
          rows: MetadataDimension[];
          metadataRevision: number;
          nextAfterDimensionId: string | null;
          nextPageToken?: string | null;
        }>(app, "metadata.dimension.list", args, current.signal);
        if (page.metadataRevision !== revision)
          throw new Error("Metadata changed");
        return page;
      });
      if (current.signal.aborted) return;
      const choices = activeFactDimensions(result.rows);
      if (!choices.length || choices.length > 128)
        throw new Error("No bounded layout");
      setDimensions(choices);
    } catch {
      if (!current.signal.aborted)
        setError(
          "The current fact dimensions are unavailable. Refresh the application and retry.",
        );
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }
  async function chooseMembers(dimension: string, more = false) {
    const current = begin();
    const after = more ? members?.nextAfterMemberId : null;
    const token = more ? members?.nextPageToken : null;
    setAxis(dimension);
    setMembers(null);
    try {
      const page = await readProgram<MemberPage>(
        app,
        "metadata.member.list",
        memberListArguments(dimension, after, revision, token),
        current.signal,
      );
      if (current.signal.aborted) return;
      if (
        page.metadataRevision !== revision ||
        !Array.isArray(page.rows) ||
        page.rows.length > 100 ||
        !page.rows.every(
          (m) =>
            m && typeof m.member_id === "string" && typeof m.name === "string",
        ) ||
        (page.nextAfterMemberId !== null &&
          (!page.nextAfterMemberId || page.nextAfterMemberId === after))
      )
        throw new Error("Invalid page");
      setMembers(page);
    } catch {
      if (!current.signal.aborted)
        setError(
          "The member choices are unavailable or have changed. Refresh the dimensions.",
        );
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }

  const remaining = dimensions.filter((d) => !coordinate[d.dimension_id]);
  const complete = dimensions.length > 0 && remaining.length === 0;
  return (
    <section
      className="coordinate-access-review"
      aria-labelledby="coordinate-access-title"
    >
      <h3 id="coordinate-access-title" className="sr-only">
        Data access
      </h3>
      <div className="coordinate-question">
        {canExplainPerson ? (
          <label>
            Access for
            <select
              aria-label="Access for"
              value={person}
              onChange={(e) =>
                setSubjectChoice({
                  owner: activePerson,
                  subject: e.target.value,
                })
              }
            >
              <option value="">
                {canReviewResource ? "Everyone with access" : "Choose a person"}
              </option>
              {people.map((p) => (
                <option key={p.subjectId} value={p.subjectId}>
                  {p.displayName || p.username || p.subjectId}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>Everyone with access</p>
        )}
        <label>
          Resource action
          <select
            aria-label="Resource action"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            <option value="facts.write">Set a raw numeric input</option>
            <option value="facts.read">Read a numeric input</option>
          </select>
        </label>
      </div>
      <div className="coordinate-access-layout">
        <section
          className="coordinate-selection"
          aria-label="Coordinate selection"
        >
          <div className="coordinate-selection-heading">
            <h4>Coordinate</h4>
            <span>
              {dimensions.length - remaining.length} / {dimensions.length}{" "}
              selected
            </span>
          </div>
          <div className="coordinate-access-dimensions">
            {dimensions.map((d) => {
              const value = coordinate[d.dimension_id];
              const name = memberNames[d.dimension_id] || value;
              return (
                <div
                  key={d.dimension_id}
                  className={
                    axis === d.dimension_id
                      ? "coordinate-dimension-open"
                      : undefined
                  }
                >
                  <button
                    className="coordinate-dimension-choice"
                    type="button"
                    aria-expanded={axis === d.dimension_id}
                    aria-label={`Choose member: ${d.name} ${name || "Choose member"}${value && value !== name ? ` (${value})` : ""}`}
                    onClick={() => {
                      if (axis === d.dimension_id) {
                        reset();
                        setAxis("");
                        setMembers(null);
                      } else void chooseMembers(d.dimension_id);
                    }}
                  >
                    <span>{d.name}</span>{" "}
                    <strong>{name || "Choose member"}</strong>
                  </button>
                  {axis === d.dimension_id && members && (
                    <div className="coordinate-member-picker">
                      <label>
                        Member of {d.name}
                        <select
                          aria-label={`Member of ${d.name}`}
                          value={value || ""}
                          onChange={(e) => {
                            const next = e.target.value;
                            const member = members.rows.find(
                              (m) =>
                                m.member_id === next && m.status === "Active",
                            );
                            if (next && !member) return;
                            setCoordinate((current) => ({
                              ...current,
                              [d.dimension_id]: next,
                            }));
                            setMemberNames((current) => ({
                              ...current,
                              [d.dimension_id]: member?.name || "",
                            }));
                          }}
                        >
                          <option value="">Choose a member</option>
                          {value &&
                            !members.rows.some(
                              (m) => m.member_id === value,
                            ) && (
                              <option value={value}>
                                {name} · {value} (selected)
                              </option>
                            )}
                          {members.rows
                            .filter((m) => m.status === "Active")
                            .map((m) => (
                              <option key={m.member_id} value={m.member_id}>
                                {m.name} · {m.member_id}
                              </option>
                            ))}
                        </select>
                      </label>
                      {members.nextAfterMemberId && (
                        <button
                          type="button"
                          onClick={() => void chooseMembers(axis, true)}
                        >
                          Next members
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {busy && <p role="status">Loading coordinate choices…</p>}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={() => void showDimensions()}
          >
            Refresh coordinate choices
          </button>
          {complete && (
            <details className="coordinate-identifiers">
              <summary>Coordinate identifiers</summary>
              <dl>
                {dimensions.map((d) => (
                  <div key={d.dimension_id}>
                    <dt>{d.dimension_id}</dt>
                    <dd>
                      <code>{coordinate[d.dimension_id]}</code>
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </section>
        <div className="coordinate-access-answer">
          {!complete && dimensions.length > 0 && (
            <p className="coordinate-selection-prompt">
              Choose a member for {remaining.length} remaining{" "}
              {remaining.length === 1 ? "dimension" : "dimensions"} to see{" "}
              {person ? `${personName}’s access` : "who has access"}.
            </p>
          )}
          {complete && person ? (
            <CoordinateAccessDecision
              key={canonicalJson([
                app.workspaceId,
                app.applicationId,
                revision,
                action,
                coordinate,
                person,
              ])}
              app={app}
              revision={revision}
              dimensions={dimensions}
              action={action}
              coordinate={coordinate}
              person={person}
              personName={personName}
            />
          ) : complete && canReviewResource ? (
            <ResourceAccessRoster
              key={canonicalJson([action, coordinate])}
              app={app}
              revision={revision}
              resource={{ action, coordinate }}
            />
          ) : (
            complete && <p>Choose a person to inspect their access.</p>
          )}
        </div>
      </div>
    </section>
  );
}
