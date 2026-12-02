/**
 * Nolo Router Performance & Bundle Size Benchmark
 *
 * Run with: `bun packages/app/routing/router.bench.ts`
 *
 * Measures:
 * 1. Route matching speed across small (10), medium (100), and large (500) route trees
 *    (both raw array via WeakMap and explicit `compileRoutes`).
 * 2. Minified bundle size (raw / gzip / brotli) for Core, React Adapter, minimal
 *    tree-shaken app, bun-nolo main-site facade, and `nolo/router` bundle.
 * 3. SSR `renderToString` + `hydrateRoot` round-trip latency and consistency.
 * 4. Navigation state preservation across 100 consecutive SPA route transitions.
 */
import React, { useState } from "react";
import { act } from "react";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { resolve } from "node:path";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { JSDOM } from "jsdom";

import { compileRoutes, matchRoutes, type RouteObject } from "./core";
import {
  BrowserRouter,
  Outlet,
  StaticRouter,
  useNavigate,
  useParams,
  type ReactRouteObject,
} from "./react";

function buildRouteTree(count: number): RouteObject[] {
  const children: RouteObject[] = [{ index: true, id: "home" }];
  const staticCount = Math.floor(count * 0.6);
  const dynamicCount = Math.floor(count * 0.3);
  const nestedCount = Math.max(1, count - staticCount - dynamicCount - 2);
  for (let i = 0; i < staticCount; i++) {
    children.push({ path: `page-${i}`, id: `page-${i}` });
  }
  for (let i = 0; i < dynamicCount; i++) {
    children.push({ path: `items-${i}/:id`, id: `items-${i}` });
  }
  for (let i = 0; i < nestedCount; i++) {
    children.push({
      path: `section-${i}`,
      id: `section-${i}`,
      children: [
        { index: true, id: `section-${i}-index` },
        { path: ":slug/edit", id: `section-${i}-edit` },
      ],
    });
  }
  children.push({ path: "*", id: "not-found" });
  return [{ path: "/", id: "root", children }];
}

function benchRouteMatching() {
  console.log("=== 1. Route Matching Speed ===");
  const tiers = [
    { label: "small", count: 10, iterations: 50_000 },
    { label: "medium", count: 100, iterations: 20_000 },
    { label: "large", count: 500, iterations: 5_000 },
  ];

  for (const { label, count, iterations } of tiers) {
    const routes = buildRouteTree(count);
    const compiled = compileRoutes(routes);
    const paths = [
      `/page-${Math.floor(count * 0.3)}`,
      `/items-${Math.floor(count * 0.15)}/abc-123`,
      `/section-0/hello-world/edit`,
      `/does/not/exist/404`,
    ];

    for (let i = 0; i < 500; i++) matchRoutes(routes, paths[i & 3]);

    const t0 = performance.now();
    for (let i = 0; i < iterations; i++) matchRoutes(routes, paths[i & 3]);
    const rawMs = performance.now() - t0;

    const t1 = performance.now();
    for (let i = 0; i < iterations; i++) matchRoutes(compiled, paths[i & 3]);
    const compiledMs = performance.now() - t1;

    console.log(
      `${label.padEnd(6)} (${String(count).padStart(3)} routes) | raw-WeakMap: ${((rawMs * 1000) / iterations).toFixed(2)} us/op (${Math.round((iterations / rawMs) * 1000).toLocaleString()} ops/s) | precompiled: ${((compiledMs * 1000) / iterations).toFixed(2)} us/op (${Math.round((iterations / compiledMs) * 1000).toLocaleString()} ops/s)`,
    );
  }
}

async function measureBundle(label: string, entry: string, externals: string[]) {
  const res = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    sourcemap: "none",
    external: externals,
  });
  if (!res.success) {
    throw new Error(`Bundle failed for ${label}: ${res.logs.map((l) => l.message).join("\n")}`);
  }
  const text = await res.outputs[0].text();
  const buf = Buffer.from(text, "utf8");
  const gz = gzipSync(buf, { level: 9 });
  const br = brotliCompressSync(buf);
  console.log(
    `${label.padEnd(36)} | raw: ${(buf.length / 1024).toFixed(2)} KB (${buf.length} B) | gzip: ${(gz.length / 1024).toFixed(2)} KB (${gz.length} B) | brotli: ${(br.length / 1024).toFixed(2)} KB (${br.length} B)`,
  );
}

async function benchBundles() {
  console.log("\n=== 2. Bundle Size (minified ESM) ===");
  const dir = import.meta.dir;
  await measureBundle("core/index.ts (Router Core)", resolve(dir, "core/index.ts"), []);
  await measureBundle("react/index.ts (Core + React)", resolve(dir, "react/index.ts"), [
    "react",
    "react/jsx-runtime",
  ]);
  await measureBundle("index.tsx (main-site facade)", resolve(dir, "index.tsx"), [
    "react",
    "react-dom",
    "react/jsx-runtime",
    "app/viewTransitions",
    "app/stackNavViewTransitions",
  ]);
  await measureBundle("noloAppRouter.tsx (nolo/router)", resolve(dir, "noloAppRouter.tsx"), [
    "react",
    "react/jsx-runtime",
  ]);
}

function benchSsrHydrationAndNavigationState() {
  console.log("\n=== 3. SSR Matching, Hydration & Navigation State Preservation ===");
  let triggerNav: ((to: string) => void) | null = null;

  function Shell() {
    const [preservedToken] = useState(() => "shell-mounted-once");
    const navigate = useNavigate();
    triggerNav = navigate;
    return (
      <div data-token={preservedToken}>
        <Outlet />
      </div>
    );
  }

  function Detail() {
    const { id } = useParams<"id">();
    return <span>item-{id}</span>;
  }

  const routes: ReactRouteObject[] = [
    {
      path: "/",
      element: <Shell />,
      children: [
        { index: true, element: <span>home</span> },
        { path: "items/:id", element: <Detail /> },
      ],
    },
  ];

  // SSR render benchmark (500 renders)
  const ssrStart = performance.now();
  let ssrHtml = "";
  for (let i = 0; i < 500; i++) {
    ssrHtml = renderToString(<StaticRouter location={`/items/${i}`} routes={routes} />);
  }
  const ssrMs = performance.now() - ssrStart;
  console.log(
    `SSR renderToString (500 renders): ${ssrMs.toFixed(2)}ms | ${(ssrMs / 500).toFixed(3)} ms/render`,
  );

  // Hydration + 100 SPA transitions verifying shell state preservation
  const dom = new JSDOM(`<!doctype html><html><body><div id="root">${ssrHtml}</div></body></html>`, {
    url: "https://bench.test/items/499",
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevActEnv = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  (globalThis as any).HTMLElement = dom.window.HTMLElement;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  try {
    const container = dom.window.document.getElementById("root")!;
    const h0 = performance.now();
    let root: ReturnType<typeof hydrateRoot>;
    act(() => {
      root = hydrateRoot(
        container,
        <BrowserRouter initialUrl="/items/499" routes={routes} />,
      );
    });
    const hydrateMs = performance.now() - h0;

    const shellNodeBefore = container.querySelector('[data-token="shell-mounted-once"]');
    const navStart = performance.now();
    for (let i = 0; i < 100; i++) {
      act(() => {
        triggerNav!(`/items/${i}`);
      });
    }
    const navMs = performance.now() - navStart;
    const shellNodeAfter = container.querySelector('[data-token="shell-mounted-once"]');
    const sameShellInstance = shellNodeBefore !== null && shellNodeBefore === shellNodeAfter;

    console.log(
      `Hydration (single mount): ${hydrateMs.toFixed(2)}ms | 100 SPA navigations: ${navMs.toFixed(2)}ms (${(navMs / 100).toFixed(3)} ms/nav) | shell DOM/state preserved: ${sameShellInstance}`,
    );

    act(() => {
      root!.unmount();
    });
  } finally {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true });
    (globalThis as any).HTMLElement = prevHTMLElement;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    dom.window.close();
  }
}

benchRouteMatching();
await benchBundles();
benchSsrHydrationAndNavigationState();
