import React, { useState } from "react";

export interface JsonTreeColors {
  text?: string;
  secondary?: string;
  key?: string;
  string?: string;
  number?: string;
  boolean?: string;
  null?: string;
}

interface JsonTreeViewProps {
  data: unknown;
  defaultExpanded?: boolean;
  colors?: JsonTreeColors;
}

const DEFAULT_COLORS: Required<JsonTreeColors> = {
  text: "#222",
  secondary: "#888",
  key: "#881391",
  string: "#067d17",
  number: "#1750eb",
  boolean: "#1750eb",
  null: "#777",
};

const renderPrimitive = (value: unknown, colors: Required<JsonTreeColors>) => {
  if (value === null) {
    return <span style={{ color: colors.null }}>null</span>;
  }
  if (value === undefined) {
    return <span style={{ color: colors.secondary }}>undefined</span>;
  }
  if (typeof value === "string") {
    return <span style={{ color: colors.string }}>{JSON.stringify(value)}</span>;
  }
  if (typeof value === "number") {
    return <span style={{ color: colors.number }}>{String(value)}</span>;
  }
  if (typeof value === "boolean") {
    return <span style={{ color: colors.boolean }}>{String(value)}</span>;
  }
  return <span style={{ color: colors.text }}>{String(value)}</span>;
};

interface JsonNodeProps {
  label?: string;
  value: unknown;
  depth: number;
  defaultExpanded: boolean;
  colors: Required<JsonTreeColors>;
}

const JsonNode: React.FC<JsonNodeProps> = ({
  label,
  value,
  depth,
  defaultExpanded,
  colors,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === "object";

  const labelEl =
    label !== undefined ? (
      <span style={{ color: colors.key, fontWeight: 600 }}>
        {label}
        <span style={{ color: colors.secondary, fontWeight: 400 }}>: </span>
      </span>
    ) : null;

  if (!isObject) {
    return (
      <div style={{ marginLeft: depth > 0 ? 15 : 0, lineHeight: 1.5 }}>
        {labelEl}
        {renderPrimitive(value, colors)}
      </div>
    );
  }

  const entries: Array<[string, unknown]> = isArray
    ? (value as unknown[]).map((item, idx) => [String(idx), item])
    : Object.entries(value as Record<string, unknown>);

  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  if (entries.length === 0) {
    return (
      <div style={{ marginLeft: depth > 0 ? 15 : 0, lineHeight: 1.5 }}>
        {labelEl}
        <span style={{ color: colors.secondary }}>
          {openBracket}
          {closeBracket}
        </span>
      </div>
    );
  }

  return (
    <div style={{ marginLeft: depth > 0 ? 15 : 0, lineHeight: 1.5 }}>
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        style={{
          background: "none",
          border: "none",
          padding: 0,
          margin: 0,
          cursor: "pointer",
          font: "inherit",
          color: colors.text,
          textAlign: "left",
        }}
      >
        <span
          style={{
            display: "inline-block",
            width: 14,
            color: colors.secondary,
            userSelect: "none",
          }}
        >
          {expanded ? "▾" : "▸"}
        </span>
        {labelEl}
        <span style={{ color: colors.secondary }}>
          {openBracket}
          {!expanded && (
            <>
              {isArray ? ` ${entries.length} ` : ` ${entries.length} `}
              {closeBracket}
            </>
          )}
        </span>
      </button>
      {expanded && (
        <div>
          {entries.map(([k, v]) => (
            <JsonNode
              key={k}
              label={k}
              value={v}
              depth={depth + 1}
              defaultExpanded={defaultExpanded}
              colors={colors}
            />
          ))}
          <div style={{ marginLeft: 14, color: colors.secondary }}>
            {closeBracket}
          </div>
        </div>
      )}
    </div>
  );
};

export const JsonTreeView: React.FC<JsonTreeViewProps> = ({
  data,
  defaultExpanded = true,
  colors,
}) => {
  const mergedColors: Required<JsonTreeColors> = {
    text: colors?.text ?? DEFAULT_COLORS.text,
    secondary: colors?.secondary ?? DEFAULT_COLORS.secondary,
    key: colors?.key ?? DEFAULT_COLORS.key,
    string: colors?.string ?? DEFAULT_COLORS.string,
    number: colors?.number ?? DEFAULT_COLORS.number,
    boolean: colors?.boolean ?? DEFAULT_COLORS.boolean,
    null: colors?.null ?? DEFAULT_COLORS.null,
  };

  return (
    <div
      style={{
        fontFamily: "inherit",
        color: mergedColors.text,
        wordBreak: "break-word",
      }}
    >
      <JsonNode
        value={data}
        depth={0}
        defaultExpanded={defaultExpanded}
        colors={mergedColors}
      />
    </div>
  );
};
