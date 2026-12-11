import { taskStatusLabel } from "./task-list";

export type TaskEvent = {
  event?: number;
  status: string;
  occurredAt?: string;
  claimGeneration?: number | null;
  receiptRevision?: number | null;
  errorCode?: string | null;
};

function progressGroups(events: TaskEvent[]) {
  const groups: TaskEvent[][] = [];
  for (const event of events) {
    const group = groups.at(-1);
    const prior = group?.at(-1);
    if (
      prior &&
      event.status === "Running" &&
      prior.status === "Running" &&
      !event.errorCode &&
      !prior.errorCode &&
      Number.isSafeInteger(prior.event) &&
      (prior.event ?? 0) > 0 &&
      event.event === (prior.event as number) + 1 &&
      (event.receiptRevision ?? null) === (prior.receiptRevision ?? null)
    ) {
      group!.push(event);
    } else groups.push([event]);
  }
  return groups;
}

/** A presentation of the loaded events only; never substitutes for the event log. */
export function TaskHistoryTimeline({
  events,
  latestEvent,
  formatTime,
}: {
  events: TaskEvent[];
  latestEvent?: number;
  formatTime: (value?: string) => string;
}) {
  const latest = <span className="task-event-current">Latest recorded</span>;
  return (
    <ol className="task-timeline">
      {progressGroups(events).map((group, index) => {
        const first = group[0],
          last = group[group.length - 1];
        const current = last.event !== undefined && last.event === latestEvent;
        return (
          <li
            className={current ? "current" : ""}
            key={first.event ?? `${first.status}-${first.occurredAt || index}`}
          >
            <span aria-hidden="true" />
            <div>
              {group.length > 1 ? (
                <details className="task-progress-events">
                  <summary>
                    <strong>
                      Running{" "}
                      <span className="task-update-count">
                        · {group.length} updates
                      </span>
                      {current && latest}
                    </strong>
                    <small>
                      {formatTime(first.occurredAt)} –{" "}
                      {formatTime(last.occurredAt)}
                    </small>
                  </summary>
                  <div
                    className="task-event-updates"
                    role="list"
                    aria-label="Running updates"
                  >
                    {group.map((event) => (
                      <div role="listitem" key={event.event}>
                        <span>
                          Event {event.event}
                          {event.claimGeneration != null &&
                            ` · Claim ${event.claimGeneration}`}
                        </span>
                        <small>{formatTime(event.occurredAt)}</small>
                      </div>
                    ))}
                  </div>
                </details>
              ) : (
                <>
                  <strong>
                    {taskStatusLabel(first.status)}
                    {current && latest}
                  </strong>
                  <small>{formatTime(first.occurredAt)}</small>
                  {first.errorCode && <code>{first.errorCode}</code>}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
