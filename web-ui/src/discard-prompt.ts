import type { UnsavedWorkItem } from "./unsaved-work";

export type DiscardDestination = "continue" | "sign-out" | "reload";

/** Describes the existing discard policy without choosing or executing it. */
export function describeDiscard(
  items: UnsavedWorkItem[],
  destination: DiscardDestination,
) {
  const edits = items.filter((item) => !item.retainedOperation);
  const requests = items.filter((item) => item.retainedOperation);
  const leavingTab = destination !== "continue";
  const action = destination === "sign-out" ? "sign out" : destination;
  const hasEdits = edits.length > 0;
  const hasRequests = requests.length > 0;
  const requestNotice = leavingTab
    ? `${destination === "sign-out" ? "Signing out" : "Reloading"} clears the local details used to check or retry this work. It does not cancel submitted requests.`
    : "Leaving this page does not cancel submitted requests.";
  return {
    edits,
    requests,
    title: hasEdits
      ? leavingTab
        ? `Discard changes and ${action}?`
        : "Discard unsaved changes?"
      : hasRequests
        ? leavingTab
          ? `${destination === "sign-out" ? "Sign out" : "Reload"} with unconfirmed work?`
          : "Leave this page?"
        : leavingTab
          ? `${destination === "sign-out" ? "Sign out" : "Reload"}?`
          : "Continue?",
    description: hasEdits
      ? "These edits have not been saved."
      : hasRequests
        ? leavingTab
          ? requestNotice
          : "This work will remain available in this tab."
        : "No local changes remain to discard.",
    requestsHeading: leavingTab ? "Unconfirmed work" : "Work kept in this tab",
    requestNotice,
    cancel: hasEdits ? "Keep editing" : "Stay here",
    action: hasEdits
      ? `Discard and ${action}`
      : destination === "sign-out"
        ? "Sign out"
        : destination === "reload"
          ? "Reload"
          : hasRequests
            ? "Leave page"
            : "Continue",
  };
}
