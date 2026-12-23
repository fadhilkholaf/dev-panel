import { dismissError, dismissNotice } from "../state/actions";
import { useStore } from "../state/store";
import { IconButton } from "./Button";
import { CloseIcon, WarningIcon } from "./icons";

export function Banners() {
  const errors = useStore((s) => s.errors);
  const notice = useStore((s) => s.notice);
  if (errors.length === 0 && notice === null) return null;
  return (
    <div className="banners">
      {notice !== null && (
        <div className="banner banner-notice" role="status">
          <WarningIcon />
          <p>{notice}</p>
          <IconButton label="Dismiss notice" icon={<CloseIcon />} onClick={dismissNotice} />
        </div>
      )}
      {errors.map((error) => (
        <div key={error.id} className="banner banner-error" role="alert">
          <WarningIcon />
          <p>{error.text}</p>
          <IconButton
            label="Dismiss error"
            icon={<CloseIcon />}
            onClick={() => dismissError(error.id)}
          />
        </div>
      ))}
    </div>
  );
}
