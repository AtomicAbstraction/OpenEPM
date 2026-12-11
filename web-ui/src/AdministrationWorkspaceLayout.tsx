import { type ReactNode } from "react";
import { WorkspaceMenu } from "./WorkspaceMenu";
import "./administration-workspace-layout.css";

export type AdministrationDestination = {
  label: string;
  href: string;
  active: boolean;
  group: "access" | "application";
  onNavigate: () => void;
};

export function AdministrationWorkspaceLayout({
  destinations,
  selectedLabel,
  children,
}: {
  destinations?: AdministrationDestination[];
  selectedLabel: string;
  children: ReactNode;
}) {
  if (!destinations || destinations.length < 2) return children;
  return (
    <div className="administration-area-layout">
      <WorkspaceMenu
        area="administration"
        label="Administration"
        selectedLabel={selectedLabel}
        selectionKey={destinations.find((item) => item.active)?.href}
      >
        <span className="administration-menu-label">Access &amp; policies</span>
        {destinations.map((item) => (
          <a
            key={item.href}
            href={item.href}
            data-group={item.group}
            aria-current={item.active ? "page" : undefined}
            onClick={(event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              event.preventDefault();
              item.onNavigate();
            }}
          >
            {item.label}
          </a>
        ))}
      </WorkspaceMenu>
      {children}
    </div>
  );
}
