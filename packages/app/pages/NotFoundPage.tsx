import React from "react";
import PublicStatusPage from "render/web/ui/PublicStatusPage";

// 404 页面：复用统一状态页组件（语义化单个 h1，不套 <main>）。
const NotFoundPage: React.FC = () => {
  return <PublicStatusPage kind="not_found" />;
};

export default NotFoundPage;
