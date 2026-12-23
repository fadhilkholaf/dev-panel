import type { ComponentProps, MouseEvent, ReactNode } from "react";

interface ButtonProps extends Omit<ComponentProps<"button">, "disabled"> {
  icon?: ReactNode;
  variant?: "primary" | "danger" | "quiet";
  /**
   * Uses aria-disabled instead of `disabled`: a button that turns itself off when pressed would
   * otherwise drop keyboard focus.
   */
  unavailable?: boolean;
}

export function Button({
  icon,
  variant,
  unavailable = false,
  className = "",
  type = "button",
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (unavailable) event.preventDefault();
    else onClick?.(event);
  };
  return (
    <button
      {...rest}
      type={type}
      className={`btn ${variant ? `btn-${variant}` : ""} ${className}`}
      aria-disabled={unavailable || undefined}
      onClick={handleClick}
    >
      {icon}
      {children !== undefined && <span className="btn-label">{children}</span>}
    </button>
  );
}

/** For icon-only buttons: the label is both the accessible name and the tooltip. */
export function IconButton({ label, ...rest }: Omit<ButtonProps, "children"> & { label: string }) {
  return (
    <Button variant="quiet" {...rest} className="btn-icon" aria-label={label} title={label} />
  );
}
