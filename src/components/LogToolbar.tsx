import {
  useEffect,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";

const SEARCH_DELAY_MS = 150;

interface LogToolbarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  /** The search that is currently applied. */
  query: string;
  /** E.g. "3 of 41". Empty if there is no search. */
  matchSummary: string;
  hasMatches: boolean;
  onlyMatches: boolean;
  wrap: boolean;
  showTime: boolean;
  paused: boolean;
  canPause: boolean;
  /** What the Pause button does. */
  pauseHint: string;
  onQueryChange: (query: string) => void;
  onStep: (direction: 1 | -1) => void;
  onLeaveSearch: () => void;
  onOnlyMatchesChange: (value: boolean) => void;
  onWrapChange: (value: boolean) => void;
  /** Missing = the time cannot be shown. */
  onShowTimeChange?: (value: boolean) => void;
  onPausedChange: (value: boolean) => void;
  onClear: () => void;
  onCopy: () => void;
  /** More buttons. */
  children?: ReactNode;
}

export function LogToolbar(props: LogToolbarProps): ReactElement {
  const { query, onQueryChange, hasMatches, paused } = props;
  const [draft, setDraft] = useState(query);

  useEffect(() => {
    if (draft === query) return;
    const timer = setTimeout(() => onQueryChange(draft), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, query, onQueryChange]);

  const change = (value: string) => {
    setDraft(value);
    if (value === "") onQueryChange("");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Enter and Escape belong to the input method while it is composing.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      change("");
      props.onLeaveSearch();
    } else if (event.key === "Enter") {
      event.preventDefault();
      // Applying a new search already goes to a match.
      if (draft !== query) onQueryChange(draft);
      else props.onStep(event.shiftKey ? -1 : 1);
    }
  };

  return (
    <div className="log-toolbar" role="group" aria-label="Log tools">
      <div className="log-tools log-tools-search">
        <div className="log-search">
          <SearchIcon />
          <input
            ref={props.inputRef}
            type="text"
            value={draft}
            placeholder="Search logs"
            aria-label="Search logs"
            title="Search logs (Ctrl+F)"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => change(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <span className="log-count">{props.matchSummary}</span>
        </div>
        <button
          type="button"
          className="log-button log-button-icon"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={!hasMatches}
          onClick={() => props.onStep(-1)}
        >
          <ArrowIcon up />
        </button>
        <button
          type="button"
          className="log-button log-button-icon"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={!hasMatches}
          onClick={() => props.onStep(1)}
        >
          <ArrowIcon />
        </button>
        <Toggle
          label="Only matches"
          title="Hide lines that do not match the search"
          pressed={props.onlyMatches}
          disabled={query === ""}
          onChange={props.onOnlyMatchesChange}
        />
      </div>
      <div className="log-tools">
        {props.children}
        <Toggle
          label="Wrap"
          title="Wrap long lines"
          pressed={props.wrap}
          onChange={props.onWrapChange}
        />
        {props.onShowTimeChange && (
          <Toggle
            label="Time"
            title="Show when each line was printed"
            pressed={props.showTime}
            onChange={props.onShowTimeChange}
          />
        )}
        <span className="log-divider" />
        <button
          type="button"
          className="log-button"
          title={paused ? "Show new output again" : props.pauseHint}
          disabled={!props.canPause}
          onClick={() => props.onPausedChange(!paused)}
        >
          {paused ? "Resume" : "Pause"}
        </button>
        <button type="button" className="log-button" onClick={props.onClear}>
          Clear
        </button>
        <button
          type="button"
          className="log-button"
          title="Copy the selected text, or every line shown"
          // Keeps the text selection that is about to be copied.
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onCopy}
        >
          Copy
        </button>
      </div>
    </div>
  );
}

function Toggle(props: {
  label: string;
  title: string;
  pressed: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="log-button log-toggle"
      aria-pressed={props.pressed}
      title={props.title}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.pressed)}
    >
      <span className="log-toggle-box" aria-hidden="true">
        {props.pressed && <CheckIcon />}
      </span>
      {props.label}
    </button>
  );
}

const ICON = {
  width: 12,
  height: 12,
  viewBox: "0 0 12 12",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function SearchIcon(): ReactElement {
  return (
    <svg {...ICON}>
      <circle cx="5" cy="5" r="3.5" />
      <path d="M7.6 7.6 10.5 10.5" />
    </svg>
  );
}

function ArrowIcon({ up = false }: { up?: boolean }): ReactElement {
  return (
    <svg {...ICON}>
      <path d={up ? "M2.5 7.5 6 4l3.5 3.5" : "M2.5 4.5 6 8l3.5-3.5"} />
    </svg>
  );
}

function CheckIcon(): ReactElement {
  return (
    <svg {...ICON} width={10} height={10}>
      <path d="M2.5 6.5 5 9l4.5-6" />
    </svg>
  );
}
