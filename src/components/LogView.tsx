import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type WheelEvent,
} from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { toAppError } from "../lib/ipc";
import { entryText, type LogRows } from "../lib/logBuffer";
import { setLogTime, setLogWrap } from "../state/actions";
import { useStore } from "../state/store";
import { useFindShortcut } from "../state/useFindShortcut";
import { useLogSearch } from "../state/useLogs";
import { LogRow, readLogSelection, selectedText } from "./LogRow";
import { LogToolbar } from "./LogToolbar";
import "./logs.css";

const NOTICE_MS = 2500;

interface LogViewProps {
  /** Whose log this is. */
  name: string;
  rows: LogRows;
  /** False until it is known which lines there are. */
  loaded: boolean;
  /** Rejects with an AppError. */
  onClear: () => Promise<void>;
  paused: boolean;
  canPause: boolean;
  pauseHint: string;
  onPausedChange: (paused: boolean) => void;
  /** Whether to offer the time at which each line arrived. */
  hasTime: boolean;
  /** Shown while there are no lines, unless a search is what hides them. */
  emptyText: string;
  /** More buttons for the toolbar. */
  tools?: ReactNode;
  /** Problems with this log, shown above the lines. */
  children?: ReactNode;
}

/** Shows any log. Mount it with a key, so that a search does not carry over to another one. */
export function LogView(props: LogViewProps): ReactElement {
  const { name, loaded, paused } = props;
  const wrap = useStore((s) => s.logWrap);
  const showTime = useStore((s) => s.logTime) && props.hasTime;
  const [onlyMatches, setOnlyMatches] = useState(false);
  const [query, setQuery] = useState("");
  const [currentKey, setCurrentKey] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useNotice();
  const viewport = useRef<ViewportHandle>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const { needle, matches, done } = useLogSearch(props.rows, query);
  const filtering = onlyMatches && needle !== "";
  const rows = filtering ? matches : props.rows;

  const goTo = useCallback((key: number) => {
    setCurrentKey(key);
    viewport.current?.reveal(key);
  }, []);

  // A new search goes to the nearest match once; later matches do not move the view.
  const settledNeedle = useRef("");
  useEffect(() => {
    if (!done || settledNeedle.current === needle) return;
    settledNeedle.current = needle;
    const from = matches.lowerBound(viewport.current?.topKey() ?? Infinity);
    const nearest = matches.at(Math.min(from, matches.length - 1));
    if (nearest) goTo(nearest.key);
  }, [done, needle, matches, goTo]);

  const step = (direction: 1 | -1) => {
    if (matches.length === 0) return;
    const from = currentKey ?? viewport.current?.topKey() ?? Infinity;
    const index =
      direction === 1 ? matches.lowerBound(from + 0.25) : matches.lowerBound(from) - 1;
    const wrapped = (index + matches.length) % matches.length;
    // Someone going through matches wants to read them, not the latest output.
    viewport.current?.stopFollowing();
    goTo(matches.at(wrapped)!.key);
    setNotice({ text: `Match ${wrapped + 1} of ${matches.length}`, quiet: true });
  };

  useFindShortcut(searchInput);

  const changeQuery = useCallback((value: string) => {
    setQuery(value);
    setCurrentKey(null);
  }, []);

  const clear = () => {
    setActionError(null);
    props.onClear().catch((error: unknown) => {
      setActionError(`Could not clear the log. ${toAppError(error).message}`);
    });
  };

  const copy = async () => {
    const selection = viewport.current?.selectedText() ?? "";
    let text = selection;
    let count = 0;
    if (text === "") {
      const lines: string[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const entry = rows.at(i)!;
        lines.push(entryText(entry));
        if (entry.kind === "line") count += 1;
      }
      text = lines.join("\n");
    }
    if (selection === "" && count === 0) {
      setNotice({ text: "Nothing to copy" });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setActionError(null);
      setNotice({
        text:
          selection !== ""
            ? "Copied selection"
            : `Copied ${count === 1 ? "1 line" : `${count.toLocaleString("en-US")} lines`}`,
      });
    } catch {
      setActionError("Could not copy to the clipboard. Click in the window and try again.");
    }
  };

  const currentIndex = currentKey === null ? -1 : matches.indexOfKey(currentKey);

  return (
    <section className="log-view" aria-label={`Log of ${name}`}>
      <LogToolbar
        inputRef={searchInput}
        query={query}
        matchSummary={needle === "" ? "" : summarize(currentIndex, matches.length, done)}
        hasMatches={matches.length > 0}
        onlyMatches={onlyMatches}
        wrap={wrap}
        showTime={showTime}
        paused={paused}
        canPause={props.canPause}
        pauseHint={props.pauseHint}
        onQueryChange={changeQuery}
        onStep={step}
        onLeaveSearch={() => viewport.current?.focus()}
        onOnlyMatchesChange={setOnlyMatches}
        onWrapChange={setLogWrap}
        onShowTimeChange={props.hasTime ? setLogTime : undefined}
        onPausedChange={props.onPausedChange}
        onClear={clear}
        onCopy={() => void copy()}
      >
        {props.tools}
      </LogToolbar>
      {paused && (
        <div className="log-banner log-banner-paused">
          <PauseIcon />
          <span>Paused. New output appears when you resume.</span>
        </div>
      )}
      {props.children}
      {actionError && (
        <div className="log-banner log-banner-error" role="alert">
          <span>{actionError}</span>
          <button type="button" className="log-button" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <LogViewport
        ref={viewport}
        rows={rows}
        oldestKey={props.rows.at(0)?.key ?? null}
        filterKey={filtering ? needle : ""}
        label={`${name} output`}
        wrap={wrap}
        showTime={showTime}
        needle={needle}
        currentKey={currentKey}
      >
        {rows.length === 0 && (
          <p className={loaded ? "log-empty" : "log-empty log-empty-loading"}>
            {!filtering || props.rows.length === 0
              ? props.emptyText
              : done
                ? `No lines match "${query}".`
                : "Searching…"}
          </p>
        )}
        <div role="status" className={notice && !notice.quiet ? "log-notice" : "log-sr"}>
          {notice?.text}
        </div>
      </LogViewport>
    </section>
  );
}

function summarize(currentIndex: number, count: number, done: boolean): string {
  if (!done) return "Searching…";
  if (count === 0) return "No matches";
  const total = count.toLocaleString("en-US");
  if (currentIndex >= 0) return `${(currentIndex + 1).toLocaleString("en-US")} of ${total}`;
  return count === 1 ? "1 match" : `${total} matches`;
}

interface Notice {
  text: string;
  /** Only for screen readers. */
  quiet?: boolean;
}

/** A message that goes away by itself. */
function useNotice(): [Notice | null, (notice: Notice) => void] {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice];
}

/** Must match --log-row-height in logs.css. */
const ROW_HEIGHT = 18;
const MAX_CHARS_ONE_LINE = 4000;
const MAX_CHARS_WRAPPED = 16_000;
/** Rounding of scroll positions on scaled displays. */
const END_TOLERANCE = 2;
/** Smooth scrolling needs a few frames to visibly leave the end. */
const LEAVE_END_MS = 250;

interface ViewportHandle {
  focus: () => void;
  stopFollowing: () => void;
  reveal: (key: number) => void;
  /** Key of the first visible row, or null while following the end. */
  topKey: () => number | null;
  selectedText: () => string;
}

interface LogViewportProps {
  ref: Ref<ViewportHandle>;
  rows: LogRows;
  /** Oldest row of the whole log, whatever is filtered out. */
  oldestKey: number | null;
  /** Changes when a different set of rows is shown. */
  filterKey: string;
  label: string;
  wrap: boolean;
  showTime: boolean;
  needle: string;
  currentKey: number | null;
  children: ReactNode;
}

function LogViewport(props: LogViewportProps): ReactElement {
  const { rows, oldestKey, filterKey, wrap, showTime, needle, currentKey } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);

  // Following the end: state for rendering, ref for event handlers, which may
  // run several times before the next render.
  const [following, setFollowingState] = useState(true);
  const followingRef = useRef(true);
  const setFollowing = useCallback((value: boolean) => {
    followingRef.current = value;
    setFollowingState(value);
  }, []);

  // Rows at both ends of a text selection stay mounted, or the browser would
  // drop the selection as soon as they scroll out of view.
  const [pinned, setPinned] = useState<{ start: number; end: number } | null>(null);
  useEffect(() => {
    const onSelectionChange = () => {
      const selection = scroller.current && readLogSelection(scroller.current);
      setPinned((previous) => {
        if (!selection) return null;
        const { startKey: start, endKey: end } = selection;
        return previous?.start === start && previous.end === end ? previous : { start, end };
      });
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement, number>({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: useCallback((index: number) => rows.at(index)?.key ?? index, [rows]),
    overscan: 10,
    rangeExtractor: useCallback(
      (range: Range) => {
        const indexes = defaultRangeExtractor(range);
        if (!pinned) return indexes;
        const extra = [pinned.start, pinned.end]
          .map((key) => rows.indexOfKey(key))
          .filter((index) => index >= 0);
        return [...new Set([...indexes, ...extra])].sort((a, b) => a - b);
      },
      [pinned, rows],
    ),
    // Keeps what is on screen in place when rows are removed at the top.
    anchorTo: "end",
    followOnAppend: following,
    scrollEndThreshold: END_TOLERANCE,
  });

  const lastScroll = useRef({ top: 0, height: 0, topKey: null as number | null });
  const leavingUntil = useRef(0);

  const leaveEnd = () => {
    const element = scroller.current;
    if (!element || element.scrollTop <= 0) return;
    leavingUntil.current = performance.now() + LEAVE_END_MS;
    if (!followingRef.current) return;
    virtualizer.cancelScroll();
    setFollowing(false);
  };

  const goToEnd = () => {
    leavingUntil.current = 0;
    setFollowing(true);
    virtualizer.scrollToEnd();
  };

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    const last = lastScroll.current;
    const { scrollTop: top, scrollHeight: height } = element;
    // Moving up is the user's doing, unless the content shrank or the end came
    // closer because the window grew.
    const furthest = Math.min(last.top, height - element.clientHeight);
    const movedUp = top < furthest - 0.5 && height >= last.height;
    lastScroll.current = {
      top,
      height,
      topKey: virtualizer.getVirtualItemForOffset(top)?.key ?? null,
    };
    if (movedUp) {
      if (followingRef.current) setFollowing(false);
    } else if (
      !followingRef.current &&
      isAtEnd(element) &&
      performance.now() >= leavingUntil.current
    ) {
      setFollowing(true);
    }
  };

  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) leaveEnd();
    else if (event.deltaY > 0) leavingUntil.current = 0;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey && !event.altKey && !event.shiftKey && event.code === "KeyA") {
      event.preventDefault();
      if (scroller.current) document.getSelection()?.selectAllChildren(scroller.current);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === "Home" && !event.shiftKey) {
      event.preventDefault();
      leaveEnd();
      virtualizer.scrollToOffset(0);
    } else if (event.key === "End" && !event.shiftKey) {
      event.preventDefault();
      goToEnd();
    } else if (event.key === "PageUp" || event.key === "ArrowUp") {
      // The browser does the scrolling.
      leaveEnd();
    }
  };

  // Another set of rows, or other row heights: stay at the same line.
  const mode = `${wrap ? "wrap" : "line"} ${filterKey}`;
  const lastMode = useRef(mode);
  const lastFilterKey = useRef(filterKey);
  // The few rows of a filtered list often fit the window, which counts as being
  // at the end. So the place to return to is remembered from before.
  const beforeFilter = useRef({ following: true, topKey: null as number | null });
  useLayoutEffect(() => {
    if (lastMode.current === mode) return;
    lastMode.current = mode;
    virtualizer.measure();
    let { topKey } = lastScroll.current;
    const filterStarts = lastFilterKey.current === "" && filterKey !== "";
    const filterEnds = lastFilterKey.current !== "" && filterKey === "";
    lastFilterKey.current = filterKey;
    if (filterStarts) {
      beforeFilter.current = { following: followingRef.current, topKey };
    } else if (filterEnds) {
      const match = currentKey === null ? -1 : rows.indexOfKey(currentKey);
      setFollowing(match < 0 && beforeFilter.current.following);
      if (match >= 0) {
        leavingUntil.current = performance.now() + LEAVE_END_MS;
        virtualizer.scrollToIndex(match, { align: "center" });
        return;
      }
      topKey = beforeFilter.current.topKey;
    }
    if (followingRef.current) {
      virtualizer.scrollToEnd();
    } else if (topKey !== null && rows.length > 0) {
      const index = Math.min(rows.lowerBound(topKey), rows.length - 1);
      virtualizer.scrollToIndex(index, { align: "start" });
    }
  }, [mode, filterKey, currentKey, rows, setFollowing, virtualizer]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (followingRef.current) {
      if (rows.length > 0 && !isAtEnd(element)) virtualizer.scrollToEnd();
    } else if (element.scrollHeight <= element.clientHeight) {
      // Nothing to scroll (any more), e.g. after a clear.
      setFollowing(true);
    }
    // Measured heights are kept per row and would pile up over a day.
    if (oldestKey !== null && virtualizer.itemSizeCache.size > 2 * rows.length + 1000) {
      for (const key of virtualizer.itemSizeCache.keys()) {
        if (key < oldestKey) virtualizer.itemSizeCache.delete(key);
      }
    }
  }, [rows, oldestKey, setFollowing, virtualizer]);

  // A smaller window hides the last lines without any scroll event.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current && !isAtEnd(element)) virtualizer.scrollToEnd();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualizer]);

  // Only visible rows exist, so the horizontal scroll range would jump about.
  // Remember the widest row seen since the log was last empty.
  const isEmpty = rows.length === 0;
  const widest = useRef(0);
  useLayoutEffect(() => {
    widest.current = 0;
    sizer.current?.style.removeProperty("--log-widest");
  }, [wrap, showTime, filterKey, isEmpty]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (wrap || !element || element.scrollWidth <= element.clientWidth) return;
    if (element.scrollWidth <= widest.current) return;
    widest.current = element.scrollWidth;
    sizer.current?.style.setProperty("--log-widest", `${widest.current}px`);
  });

  const reveal = (key: number) => {
    const element = scroller.current;
    const index = rows.indexOfKey(key);
    if (!element || index < 0) return;
    const showMatch = () => requestAnimationFrame(() => revealMatch(element, key));
    const item = virtualizer.measurementsCache[index];
    const visible =
      item !== undefined &&
      item.start >= element.scrollTop &&
      item.end <= element.scrollTop + element.clientHeight;
    if (visible) {
      showMatch();
    } else {
      leaveEnd();
      virtualizer.scrollToIndex(index, { align: "center", onSettled: showMatch });
    }
  };

  const copySelection = () => {
    const selection = scroller.current && readLogSelection(scroller.current);
    return selection ? selectedText(rows, selection) : "";
  };

  useImperativeHandle(props.ref, () => ({
    focus: () => scroller.current?.focus(),
    stopFollowing: leaveEnd,
    reveal,
    topKey: () => (followingRef.current ? null : lastScroll.current.topKey),
    selectedText: copySelection,
  }));

  return (
    <div className="log-body">
      <div
        ref={scroller}
        className={`log-scroller${wrap ? " log-scroller-wrap" : ""}`}
        role="region"
        aria-label={props.label}
        tabIndex={0}
        onScroll={onScroll}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        onCopy={(event) => {
          const text = copySelection();
          if (text === "") return;
          event.preventDefault();
          event.clipboardData.setData("text/plain", text);
        }}
      >
        {/* The key remounts rows, so that none stays observed after wrapping ends. */}
        <div
          key={wrap ? "wrap" : "line"}
          ref={sizer}
          className="log-sizer"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const entry = rows.at(item.index);
            if (!entry) return null;
            return (
              <div
                key={item.key}
                ref={wrap ? virtualizer.measureElement : undefined}
                className="log-line"
                data-index={item.index}
                data-key={item.key}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <LogRow
                  entry={entry}
                  showTime={showTime}
                  // The current match may be in the part that is normally cut.
                  limit={wrap || entry.key === currentKey ? MAX_CHARS_WRAPPED : MAX_CHARS_ONE_LINE}
                  needle={needle}
                  current={entry.key === currentKey}
                />
              </div>
            );
          })}
        </div>
      </div>
      {!following && !isEmpty && (
        <button
          type="button"
          className="log-button log-jump"
          onClick={() => {
            goToEnd();
            // This button is about to disappear.
            scroller.current?.focus();
          }}
        >
          <DownIcon />
          Jump to latest
        </button>
      )}
      {props.children}
    </div>
  );
}

function isAtEnd(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= END_TOLERANCE;
}

/** Scrolls sideways if the first match in the row is out of view. */
function revealMatch(scroller: HTMLElement, key: number): void {
  const match = scroller.querySelector(`[data-key="${key}"] .log-match`);
  if (!match) return;
  const area = scroller.getBoundingClientRect();
  const box = match.getBoundingClientRect();
  if (box.left < area.left + 20 || box.right > area.right - 20) {
    scroller.scrollLeft += box.left - area.left - area.width / 3;
  }
}

function PauseIcon(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
      <rect x="2" y="2" width="3" height="8" rx="0.5" />
      <rect x="7" y="2" width="3" height="8" rx="0.5" />
    </svg>
  );
}

function DownIcon(): ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 2v8M2.5 6.5 6 10l3.5-3.5" />
    </svg>
  );
}
