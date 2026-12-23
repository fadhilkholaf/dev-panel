import type { ReactNode } from "react";
import type { CommandState, ServiceState, SiteState } from "../lib/types";

function Icon({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <svg
      className={`icon ${className}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = () => (
  <Icon>
    <path d="M5 3.5v9l7-4.5z" fill="currentColor" />
  </Icon>
);

export const StopIcon = () => (
  <Icon>
    <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" />
  </Icon>
);

export const RestartIcon = () => (
  <Icon>
    <path d="M12.8 6.5A5 5 0 1 0 13 9M13 3v3.5H9.5" />
  </Icon>
);

export const EditIcon = () => (
  <Icon>
    <path d="M3 13l.7-2.8 7-7 2.1 2.1-7 7zM9.3 4.6l2.1 2.1" />
  </Icon>
);

export const DeleteIcon = () => (
  <Icon>
    <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v3.8M9.2 7v3.8" />
  </Icon>
);

export const AddIcon = () => (
  <Icon>
    <path d="M8 3.5v9M3.5 8h9" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);

export const WarningIcon = () => (
  <Icon>
    <path d="M8 2.5L14 13H2zM8 6.5v3M8 11.2v.1" />
  </Icon>
);

/** Each state has its own shape, so it can be told apart without colour. */
export function StateIcon({ state }: { state: CommandState }) {
  const className = `state-icon state-${state}`;
  switch (state) {
    case "stopped":
      return (
        <Icon className={className}>
          <rect x="4" y="4" width="8" height="8" rx="1" />
        </Icon>
      );
    case "running":
      return (
        <Icon className={className}>
          <path d="M5 3.5v9l7-4.5z" fill="currentColor" />
        </Icon>
      );
    case "crashed":
      return (
        <Icon className={className}>
          <circle cx="8" cy="8" r="5.5" />
          <path d="M6 6l4 4M10 6l-4 4" />
        </Icon>
      );
    case "starting":
      return (
        <Icon className={className}>
          <path d="M8 2.5A5.5 5.5 0 1 1 2.5 8" />
        </Icon>
      );
    case "stopping":
      return (
        <Icon className={className}>
          <path d="M8 2.5a5.5 5.5 0 0 1 0 11" />
          <path d="M8 2.5a5.5 5.5 0 0 0 0 11" strokeDasharray="1 2.6" />
        </Icon>
      );
  }
}

const SERVICE_SHAPES: Partial<Record<ServiceState, CommandState>> = {
  active: "running",
  inactive: "stopped",
  failed: "crashed",
  activating: "starting",
  reloading: "starting",
  deactivating: "stopping",
};

/** Services look like commands in the matching state. */
export function ServiceIcon({ state }: { state: ServiceState }) {
  const shape = SERVICE_SHAPES[state];
  if (shape !== undefined) return <StateIcon state={shape} />;
  return (
    <Icon className={`state-${state}`}>
      <circle cx="8" cy="8" r="5.5" />
      <path
        d={state === "masked" ? "M4.2 11.8l7.6-7.6" : "M6.3 6.4a1.7 1.7 0 1 1 2.5 1.5q-.8.4-.8 1.2M8 11v.1"}
      />
    </Icon>
  );
}

/** Sites look like services in the matching state. */
export function SiteIcon({ state }: { state: SiteState }) {
  const shapes = { up: "active", down: "failed", checking: "activating", offline: "unknown" } as const;
  return <ServiceIcon state={shapes[state]} />;
}

export const SortIcon = ({ descending }: { descending: boolean }) => (
  <Icon className="sort-icon">
    <path d={descending ? "M4 6.5l4 4 4-4" : "M4 9.5l4-4 4 4"} />
  </Icon>
);
