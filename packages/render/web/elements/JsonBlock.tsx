// JsonBlock.tsx
import React, { useMemo } from "react";
import { useWebTheme as useTheme } from "app/theme/webTheme";
import { JsonTreeView, type JsonTreeColors } from "./JsonTreeView";

interface JsonBlockProps {
  rawCode: string;
  showPreview: boolean;
  codeBlockPadding: string;
  className?: string;
}

type AppTheme =
  | {
      mode?: "dark" | "light";
      space?: Record<string | number, string>;
      backgroundSecondary?: string;
      backgroundGhost?: string;
      text?: string;
      textSecondary?: string;
      colorString?: string;
      colorNumber?: string;
      colorBoolean?: string;
      colorNull?: string;
      colorProperty?: string;
    }
  | null
  | undefined;

const JsonBlock: React.FC<JsonBlockProps> = ({
  rawCode,
  showPreview,
  className = "",
}) => {
  const theme: AppTheme = useTheme();

  const { jsonData, parseError } = useMemo(() => {
    if (!rawCode || rawCode.trim() === "") {
      return { jsonData: null, parseError: null };
    }
    try {
      const data = JSON.parse(rawCode);
      return { jsonData: data, parseError: null };
    } catch (error: any) {
      console.error("JSON parse error in JsonBlock:", error);
      return { jsonData: null, parseError: true };
    }
  }, [rawCode]);

  const shouldRenderPreview =
    showPreview && jsonData !== null && parseError === null;

  const colors: JsonTreeColors = useMemo(
    () => ({
      text: theme?.text,
      secondary: theme?.textSecondary,
      key: theme?.colorProperty,
      string: theme?.colorString,
      number: theme?.colorNumber,
      boolean: theme?.colorBoolean,
      null: theme?.colorNull,
    }),
    [theme]
  );

  if (shouldRenderPreview) {
    return (
      <div className={`json-view-wrapper ${className}`}>
        <JsonTreeView data={jsonData} defaultExpanded colors={colors} />
      </div>
    );
  }

  return (
    <pre className={`code-content-fallback ${className}`}>
      {rawCode || ""}
    </pre>
  );
};

export default JsonBlock;
