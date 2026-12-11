import type { SavedViewContext } from "./reference-handoff";
import type { ReturnDataView } from "./data-view-navigation";

export type RunNavigationProps = {
  view: ReturnDataView | null;
  workReturn?: { label: string; onReturn: () => void };
  onOpenView?: (view: SavedViewContext) => void;
  onOpenActivity?: () => void;
};

export function RunNavigation({
  view,
  workReturn,
  onOpenView,
  onOpenActivity,
  disabled = false,
  completed = false,
}: RunNavigationProps & { disabled?: boolean; completed?: boolean }) {
  return (
    <>
      {workReturn && (
        <button
          type="button"
          className={completed ? "primary run-return-work" : "run-return-work"}
          disabled={disabled}
          onClick={workReturn.onReturn}
        >
          {workReturn.label}
        </button>
      )}
      {view && onOpenView && (
        <button
          type="button"
          className={
            completed && !workReturn
              ? "primary run-return-view"
              : "run-return-view"
          }
          disabled={disabled}
          onClick={() =>
            onOpenView({
              viewId: view.viewId,
              viewDigest: view.viewDigest,
              analyticalRead: view.analyticalRead,
            })
          }
        >
          {workReturn ? "Open" : "Return to"} {view.name}
        </button>
      )}
      {onOpenActivity && (
        <button type="button" disabled={disabled} onClick={onOpenActivity}>
          Open Activity
        </button>
      )}
    </>
  );
}
