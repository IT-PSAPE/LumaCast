import { useId } from "react";
import { Info, Warning, XCircle } from '@phosphor-icons/react';
import { Body, Button, Label, PointContextMenu, Tooltip, usePointContextMenu, type ButtonSize, type ButtonVariant, type MenuEntry } from "@lumacast/ui";
import type { Notice } from "../presentation";

const TONES = {
  error: { name: "Error", Glyph: XCircle, className: "text-error" },
  warning: { name: "Warning", Glyph: Warning, className: "text-warning" },
  info: { name: "Information", Glyph: Info, className: "text-secondary" },
} as const;

interface NoticeButtonProps {
  notice: Notice;
  /** What can be done about it, in the menu the icon opens. */
  actions: MenuEntry[];
  /** The size of the buttons it stands beside. */
  size?: ButtonSize;
  variant?: ButtonVariant;
  /** `top` for a button at the bottom edge of the window, where the menu has to open upward. */
  menuSide?: "top" | "bottom";
  /** False for history, which was already spoken when it happened. */
  announce?: boolean;
}

/**
 * A message kept beside the button it belongs to: the icon shows how serious it
 * is, hover or keyboard focus shows all of it, and a click offers the way out.
 * Errors and warnings are spoken when they appear; information is not.
 */
export function NoticeButton({ notice, actions, size = "lg", variant, menuSide = "bottom", announce = true }: NoticeButtonProps) {
  const { name, Glyph, className } = TONES[notice.tone];
  const detailId = useId();
  const menu = usePointContextMenu();
  const label = `${name}: ${notice.title}`;
  const role = notice.tone === "error" ? "alert" : notice.tone === "warning" ? "status" : undefined;

  return (
    <>
      <Tooltip
        side="top"
        align="end"
        className="max-w-80"
        content={
          <span className="flex flex-col gap-1 py-1 wrap-anywhere">
            <Label.sm tone="primary" className="whitespace-normal">{notice.title}</Label.sm>
            {notice.detail ? <Body.sm tone="secondary" className="whitespace-pre-line">{notice.detail}</Body.sm> : null}
          </span>
        }
      >
        <Button.Icon
          label={label}
          aria-describedby={notice.detail ? detailId : undefined}
          aria-haspopup="menu"
          size={size}
          variant={variant}
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            menu.show({ clientX: rect.left, clientY: menuSide === "top" ? rect.top - 4 : rect.bottom + 4, preventDefault: () => event.preventDefault() });
          }}
        >
          <Glyph aria-hidden="true" weight="fill" className={className} />
        </Button.Icon>
      </Tooltip>
      <span className="sr-only" role={announce ? role : undefined}>
        {`${notice.title}. `}
        <span id={detailId}>{notice.detail}</span>
      </span>
      <PointContextMenu open={menu.open} position={menu.position} entries={actions} label={label} onClose={menu.close} />
    </>
  );
}
