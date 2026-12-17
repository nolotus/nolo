// render/web/ui/Kbd.tsx
//
// Renders a keyboard shortcut (chord or multi-step sequence).
// A chord splits into one <kbd> per key with "+" between caps;
// a sequence renders each step separated by "→".
//
//   <Kbd shortcut="Mod+B" />          // "Mod" = ⌘ on mac, Ctrl elsewhere
//   <Kbd shortcut={["G", "C"]} />     // multi-step sequence: G → C
//   <Kbd>Esc</Kbd>                    // single literal key
//   <Kbd>⌘ + B</Kbd>                  // pre-formatted chord, auto-split
import React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Command as LuCommand,
  CornerDownLeft as LuCornerDownLeft,
  Delete as LuDelete,
  Option as LuOption,
} from "lucide-react";
import { formatShortcut } from "app/settings/shortcutUtils";

import { kbdStyles } from "./kbd.styles";

const ICON_SIZE = 11;

const iconProps = stylex.props(kbdStyles.icon);

const KEY_ICONS: Record<string, React.ReactNode> = {
  "\u2318": <LuCommand size={ICON_SIZE} aria-hidden="true" {...iconProps} />,
  "\u232B": <LuDelete size={ICON_SIZE} aria-hidden="true" {...iconProps} />,
  "\u2325": <LuOption size={ICON_SIZE} aria-hidden="true" {...iconProps} />,
  Option: <LuOption size={ICON_SIZE} aria-hidden="true" {...iconProps} />,
  Enter: (
    <LuCornerDownLeft size={ICON_SIZE} aria-hidden="true" {...iconProps} />
  ),
};

const renderKey = (part: string): React.ReactNode =>
  Object.hasOwn(KEY_ICONS, part) ? KEY_ICONS[part] : part;

export interface KbdProps extends React.HTMLAttributes<HTMLElement> {
  /** Platform-neutral chord or multi-step sequence, e.g. "Mod+B" or ["G", "C"]. */
  shortcut?: string | readonly string[] | null;
  /** Literal key label, or a pre-formatted chord containing " + ". */
  children?: React.ReactNode;
}

const renderChordCaps = (formatted: string, capClass: string) => {
  const parts = formatted.includes(" + ")
    ? formatted.split(" + ")
    : [formatted];
  return parts.map((part, idx) => (
    <React.Fragment key={`${part}-${idx}`}>
      {idx > 0 && <span {...stylex.props(kbdStyles.sequenceSep)}>+</span>}
      <kbd className={capClass}>{renderKey(part)}</kbd>
    </React.Fragment>
  ));
};

const Kbd: React.FC<KbdProps> = ({
  shortcut,
  children,
  className,
  ...rest
}) => {
  const capClass = [stylex.props(kbdStyles.kbd).className, className]
    .filter(Boolean)
    .join(" ");

  if (Array.isArray(shortcut)) {
    const formattedSteps = shortcut
      .map((step) => formatShortcut(step))
      .filter(Boolean);
    if (formattedSteps.length === 0) return null;
    if (formattedSteps.length === 1) {
      return (
        <span {...stylex.props(kbdStyles.sequence)} {...rest}>
          {renderChordCaps(formattedSteps[0]!, capClass)}
        </span>
      );
    }
    return (
      <span {...stylex.props(kbdStyles.sequence)} {...rest}>
        {formattedSteps.map((stepLabel, stepIdx) => (
          <React.Fragment key={`${stepLabel}-${stepIdx}`}>
            {stepIdx > 0 && (
              <span {...stylex.props(kbdStyles.sequenceSep)}>→</span>
            )}
            {renderChordCaps(stepLabel, capClass)}
          </React.Fragment>
        ))}
      </span>
    );
  }

  const label =
    typeof shortcut === "string" ? formatShortcut(shortcut) : children;
  if (shortcut === null && children === undefined) {
    return null;
  }

  const parts =
    typeof label === "string" && label.includes(" + ")
      ? label.split(" + ")
      : null;

  if (parts) {
    return (
      <span {...stylex.props(kbdStyles.sequence)} {...rest}>
        {parts.map((part, i) => (
          <React.Fragment key={`${part}-${i}`}>
            {i > 0 && <span {...stylex.props(kbdStyles.sequenceSep)}>+</span>}
            <kbd className={capClass}>{renderKey(part)}</kbd>
          </React.Fragment>
        ))}
      </span>
    );
  }

  return (
    <kbd className={capClass} {...rest}>
      {typeof label === "string" ? renderKey(label) : label}
    </kbd>
  );
};

export default Kbd;
