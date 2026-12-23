import { Fragment } from "react";
import { Modal } from "./Modal";

const SHORTCUTS: [keys: string[], description: string][] = [
  [["Ctrl", "1"], "Open Projects"],
  [["Ctrl", "2"], "Open Ports"],
  [["Ctrl", "3"], "Open Servers"],
  [["Ctrl", ","], "Open settings"],
  [["Ctrl", "F"], "Search the output or log, or filter the ports"],
  [["F1"], "Show this list"],
];

const PROJECT_SHORTCUTS: typeof SHORTCUTS = [
  [["Ctrl", "N"], "Add project"],
  [["Ctrl", "Enter"], "Start the selected command"],
  [["Ctrl", "."], "Stop the selected command"],
  [["Ctrl", "Shift", "R"], "Restart the selected command"],
  [["Alt", "Up"], "Previous command"],
  [["Alt", "Down"], "Next command"],
];

const SERVER_SHORTCUTS: typeof SHORTCUTS = [
  [["Ctrl", "N"], "Add server, or a site while the site checks are open"],
  [["Ctrl", "Shift", "R"], "Restart the selected service, after asking"],
  [["Alt", "Up"], "Previous service"],
  [["Alt", "Down"], "Next service"],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <ShortcutList shortcuts={SHORTCUTS} />
      <h3>On the Projects tab</h3>
      <ShortcutList shortcuts={PROJECT_SHORTCUTS} />
      <h3>On the Servers tab</h3>
      <ShortcutList shortcuts={SERVER_SHORTCUTS} />
    </Modal>
  );
}

function ShortcutList({ shortcuts }: { shortcuts: typeof SHORTCUTS }) {
  return (
    <dl className="shortcuts">
      {shortcuts.map(([keys, description]) => (
        <Fragment key={description}>
          <dt>
            {keys.map((key, index) => (
              <Fragment key={key}>
                {index > 0 && "+"}
                <kbd>{key}</kbd>
              </Fragment>
            ))}
          </dt>
          <dd>{description}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
