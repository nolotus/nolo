import React, {
  Component,
  Suspense,
  lazy,
  useMemo,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import type { RightSidebarApi } from "render/layout/RightSidebarContext";
import {
  buildObjectAssistantSidebarId,
  type ObjectAssistantKind,
} from "./objectAssistantRegistry";

type ObjectAssistantPanelProps = {
  kind: ObjectAssistantKind;
  contentKey?: string;
};

type ObjectAssistantPanelLoader = () => Promise<{
  default: ComponentType<ObjectAssistantPanelProps>;
}>;

const defaultLoadObjectAssistantPanel: ObjectAssistantPanelLoader = () =>
  import("./ObjectAssistantPanel");

let defaultLazyPanel: LazyExoticComponent<
  ComponentType<ObjectAssistantPanelProps>
> | null = null;

function getDefaultLazyPanel(): LazyExoticComponent<
  ComponentType<ObjectAssistantPanelProps>
> {
  if (!defaultLazyPanel) {
    defaultLazyPanel = lazy(() =>
      defaultLoadObjectAssistantPanel().catch((error) => {
        // React.lazy caches rejected promises forever on a wrapper instance.
        // Clearing the cached wrapper on failure ensures both explicit Retry
        // clicks and subsequent sidebar close/reopen cycles re-invoke import().
        defaultLazyPanel = null;
        throw error;
      }),
    );
  }
  return defaultLazyPanel;
}

type ErrorBoundaryProps = {
  children: ReactNode;
  onRetry: () => void;
};

type ErrorBoundaryState = {
  hasError: boolean;
};

class ObjectAssistantLoadBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  private handleRetry = () => {
    this.props.onRetry();
  };

  override render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-testid="object-assistant-load-error"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            height: "100%",
            padding: 20,
            fontSize: 13,
            color: "var(--text-secondary, #64748b)",
            textAlign: "center",
          }}
        >
          <span>助手面板加载失败，请检查网络后重试</span>
          <button
            type="button"
            onClick={this.handleRetry}
            style={{
              padding: "5px 12px",
              borderRadius: 8,
              border: "1px solid var(--border, rgba(148, 163, 184, 0.35))",
              background: "var(--bg-secondary, transparent)",
              color: "var(--text-primary, inherit)",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const ObjectAssistantPanelFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    data-testid="object-assistant-loading"
    style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      height: "100%",
      padding: 20,
      fontSize: 13,
      color: "var(--text-secondary, #64748b)",
    }}
  >
    正在加载助手…
  </div>
);

export type LazyObjectAssistantSidebarHostProps = ObjectAssistantPanelProps & {
  /** Test seam to inject a custom dynamic loader for chunk-failure retry verification. */
  loader?: ObjectAssistantPanelLoader;
};

export const LazyObjectAssistantSidebarHost: React.FC<
  LazyObjectAssistantSidebarHostProps
> = ({ kind, contentKey, loader }) => {
  const [retryKey, setRetryKey] = React.useState(0);

  const PanelComponent = useMemo(() => {
    if (!loader) {
      return getDefaultLazyPanel();
    }
    return lazy(loader);
  }, [loader, retryKey]);

  return (
    <ObjectAssistantLoadBoundary
      key={`${retryKey}:${kind}:${contentKey ?? ""}`}
      onRetry={() => setRetryKey((n) => n + 1)}
    >
      <Suspense fallback={<ObjectAssistantPanelFallback />}>
        <PanelComponent kind={kind} contentKey={contentKey} />
      </Suspense>
    </ObjectAssistantLoadBoundary>
  );
};

type OpenObjectAssistantSidebarArgs = {
  kind: ObjectAssistantKind;
  contentKey?: string;
  sidebarId?: string;
  width?: number;
  closeOnRouteChange?: boolean;
};

export const openObjectAssistantSidebar = (
  open: RightSidebarApi["open"],
  {
    kind,
    contentKey,
    sidebarId,
    width,
    closeOnRouteChange = true,
  }: OpenObjectAssistantSidebarArgs,
) => {
  open(
    <LazyObjectAssistantSidebarHost kind={kind} contentKey={contentKey} />,
    {
      width,
      closeOnRouteChange,
      id: sidebarId ?? buildObjectAssistantSidebarId(kind, contentKey),
    },
  );
};
