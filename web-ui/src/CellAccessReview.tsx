import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { canonicalJson } from "./api";
import { activeFactDimensions, type MetadataDimension } from "./metadata-data";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { ResourceAccessRoster, resourceAccess } from "./ResourceAccessRoster";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

type Props = {
  app?: ApplicationSummary | null;
  catalog?: ApplicationCatalog | null;
  dimensions: MetadataDimension[];
  metadataRevision: number | null;
  coordinate: Record<string, string>;
  numeric?: boolean;
  blocked?: boolean;
  children?: ReactNode;
};

export function CellAccessReview({
  app,
  catalog,
  dimensions,
  metadataRevision,
  coordinate,
  numeric = true,
  blocked = false,
  children,
}: Props) {
  const axes = activeFactDimensions(dimensions);
  const eligible = Boolean(
    app &&
      catalog &&
      numeric &&
      catalog.functions[resourceAccess] &&
      metadataRevision === catalog.revisions.metadata &&
      axes.length &&
      Object.keys(coordinate).length === axes.length &&
      axes.every(
        (axis) =>
          Object.hasOwn(coordinate, axis.dimension_id) &&
          coordinate[axis.dimension_id],
      ),
  );
  const owner =
    eligible && app && catalog
      ? canonicalJson([
          outcomeAuthorityKey(app, catalog),
          catalog.revisions.policy,
          metadataRevision,
          coordinate,
        ])
      : null;
  const [choice, setChoice] = useState<string | null>(null);
  const access = owner !== null && choice === owner;
  const root = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const focusInAccess = useRef(false);
  useEffect(() => setChoice(null), [owner]);
  useLayoutEffect(() => {
    if (!access && focusInAccess.current) {
      focusInAccess.current = false;
      if (document.activeElement === document.body)
        (
          detailsButton.current ||
          root.current
            ?.closest("aside")
            ?.querySelector<HTMLHeadingElement>("h2")
        )?.focus();
    }
  }, [access, owner]);
  return (
    <div ref={root} className="cell-inspection">
      {eligible && (
        <div
          role="group"
          aria-label="Cell inspection"
          className="cell-inspection-views"
        >
          <button
            ref={detailsButton}
            type="button"
            disabled={blocked}
            aria-pressed={!access}
            onClick={() => setChoice(null)}
          >
            Cell details
          </button>
          <button
            type="button"
            disabled={blocked}
            aria-pressed={access}
            onClick={() => setChoice(owner)}
          >
            Access
          </button>
        </div>
      )}
      <div className="cell-inspection-details" hidden={access}>
        {children}
      </div>
      {access && app && metadataRevision !== null && (
        <section
          aria-label="Numeric input access"
          onFocusCapture={() => {
            focusInAccess.current = true;
          }}
          onBlurCapture={(event) => {
            if (
              event.relatedTarget &&
              !event.currentTarget.contains(event.relatedTarget)
            )
              focusInAccess.current = false;
          }}
        >
          <CurrentCellAccessReview
            key={owner}
            app={app}
            metadataRevision={metadataRevision}
            coordinate={coordinate}
          />
        </section>
      )}
    </div>
  );
}
function CurrentCellAccessReview({
  app,
  metadataRevision,
  coordinate,
}: {
  app: ApplicationSummary;
  metadataRevision: number;
  coordinate: Record<string, string>;
}) {
  const [action, setAction] = useState("facts.read");
  return (
    <>
      <label className="cell-access-action">
        <span>Access action</span>
        <select
          aria-label="Access action"
          value={action}
          onChange={(event) => setAction(event.target.value)}
        >
          <option value="facts.read">Read a numeric input</option>
          <option value="facts.write">Set a raw numeric input</option>
        </select>
      </label>
      <ResourceAccessRoster
        app={app}
        revision={metadataRevision}
        resource={{ action, coordinate }}
      />
    </>
  );
}
