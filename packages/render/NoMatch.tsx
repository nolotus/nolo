import React from "react";
import PublicStatusPage from "render/web/ui/PublicStatusPage";

const NoMatch = ({ message }: { message?: string }) => {
  return <PublicStatusPage kind="not_found" message={message} />;
};

export default NoMatch;
