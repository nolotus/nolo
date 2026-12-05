import React from "react";
import { JsonTreeView } from "../web/elements/JsonTreeView";

export const RenderJson = ({ data }: { data: unknown }) => {
  return <JsonTreeView data={data} defaultExpanded />;
};
