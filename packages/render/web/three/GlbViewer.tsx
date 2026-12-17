/**
 * GLB / glTF 2.0 二进制预览器（纯原生 three + OrbitControls，零 @react-three/fiber / drei 依赖）。
 *
 * 职责边界：
 * - 只做「看得见的预览」：旋转/平移/缩放、自动居中、自适应相机、透视↔正交、
 *   标准视角、方向 gizmo（角落独立坐标轴视口）、包围盒辅助框、加载态与错误态；
 * - **不做几何量测**：包围盒只用于摆相机和画辅助框，界面不输出尺寸/体积/面积数字，
 *   精确数值属于 cad-analysis 的 `inspect` JSON（网格近似，单位未知）。
 *
 * 本模块会拉起 three，只在浏览器侧按需 `import()`（见 GlbModelPreview.tsx），
 * 不进 SSR 路径。
 */
import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GlbViewerStatus } from "./GlbViewerStatus";
import { glbErrorCodeLabel, loadGlbFromUrl, type GlbLoadError } from "./glbLoader";
import { disposeObject3D } from "./glbSceneDisposal";
import {
  STANDARD_VIEWS,
  boxMaxSpan,
  fitOrthographicCamera,
  fitPerspectiveCamera,
  normalizeVec3,
  shouldRefitForSize,
  type Box3Like,
  type StandardViewKey,
  type Vec3,
} from "./glbViewerModel";
import "./glbViewer.css";

export type GlbProjection = "perspective" | "orthographic";

type LoadState =
  | { phase: "loading" }
  | { phase: "error"; error: GlbLoadError }
  | { phase: "empty" }
  | { phase: "ready"; scene: THREE.Object3D };

const VIEW_BUTTONS: { key: StandardViewKey; label: string }[] = [
  { key: "front", label: "前" },
  { key: "back", label: "后" },
  { key: "left", label: "左" },
  { key: "right", label: "右" },
  { key: "top", label: "上" },
  { key: "bottom", label: "下" },
  { key: "iso", label: "等轴" },
];

const hasRenderableMesh = (root: THREE.Object3D): boolean => {
  let found = false;
  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) found = true;
  });
  return found;
};

/** Box3Like → three 的 Box3（供 Box3Helper 使用）。 */
const box3From = (box: Box3Like): THREE.Box3 =>
  new THREE.Box3(
    new THREE.Vector3(box.min[0], box.min[1], box.min[2]),
    new THREE.Vector3(box.max[0], box.max[1], box.max[2]),
  );

/** 把 three 的 Box3 转成纯数据的 Box3Like，避免把可变对象放进依赖里比较。 */
const toBox3Like = (box: THREE.Box3): Box3Like => {
  if (box.isEmpty()) {
    return { min: [-1, -1, -1], max: [1, 1, 1] };
  }
  return {
    min: [box.min.x, box.min.y, box.min.z],
    max: [box.max.x, box.max.y, box.max.z],
  };
};

/** 构建右下角独立方向 Gizmo 场景（X 红 / Y 绿 / Z 蓝），不占模型空间、不被网格遮挡。 */
const createAxesGizmoScene = (): THREE.Scene => {
  const gizmoScene = new THREE.Scene();
  const axes: Array<{ dir: [number, number, number]; color: number }> = [
    { dir: [1, 0, 0], color: 0xe5534b },
    { dir: [0, 1, 0], color: 0x57ab5a },
    { dir: [0, 0, 1], color: 0x4184e4 },
  ];
  const tipGeom = new THREE.SphereGeometry(0.14, 12, 12);
  for (const axis of axes) {
    const end = new THREE.Vector3(...axis.dir);
    const lineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), end]);
    const lineMat = new THREE.LineBasicMaterial({ color: axis.color });
    gizmoScene.add(new THREE.Line(lineGeom, lineMat));
    const tip = new THREE.Mesh(tipGeom, new THREE.MeshBasicMaterial({ color: axis.color }));
    tip.position.copy(end);
    gizmoScene.add(tip);
  }
  return gizmoScene;
};

interface NativeThreeCanvasProps {
  modelScene: THREE.Object3D;
  box: Box3Like;
  displayBox: THREE.Box3;
  maxSpan: number;
  projection: GlbProjection;
  showAxes: boolean;
  showBox: boolean;
  direction: Vec3;
  viewToken: number;
}

const NativeThreeCanvas: React.FC<NativeThreeCanvasProps> = ({
  modelScene,
  box,
  displayBox,
  maxSpan,
  projection,
  showAxes,
  showBox,
  direction,
  viewToken,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
    controls: OrbitControls;
    boxHelper: THREE.Box3Helper | null;
    gizmoScene: THREE.Scene;
    gizmoCamera: THREE.OrthographicCamera;
    showAxes: boolean;
    requestRender: () => void;
    fitCamera: (dir: Vec3) => void;
  } | null>(null);

  const [dirX, dirY, dirZ] = direction;
  const directionRef = useRef<Vec3>([dirX, dirY, dirZ]);
  directionRef.current = [dirX, dirY, dirZ];

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor("#0f1319", 1);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.appendChild(renderer.domElement);

    const rootScene = new THREE.Scene();
    rootScene.background = new THREE.Color("#0f1319");
    rootScene.add(new THREE.AmbientLight(0xffffff, 0.9));
    rootScene.add(new THREE.HemisphereLight(0xffffff, 0x20242c, 1.1));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(6, 9, 7);
    rootScene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.8);
    fillLight.position.set(-7, -4, -6);
    rootScene.add(fillLight);
    rootScene.add(modelScene);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    renderer.setSize(width, height, false);

    const camera: THREE.PerspectiveCamera | THREE.OrthographicCamera =
      projection === "orthographic"
        ? new THREE.OrthographicCamera(-2, 2, 2, -2, 0.01, 5000)
        : new THREE.PerspectiveCamera(45, width / height, 0.01, 5000);
    camera.position.set(4, 4, 4);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    controls.rotateSpeed = 0.9;
    controls.zoomSpeed = 0.9;
    controls.minDistance = maxSpan * 0.05;
    controls.maxDistance = maxSpan * 40;

    const gizmoScene = createAxesGizmoScene();
    const gizmoCamera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);

    let rafId: number | null = null;
    let disposed = false;

    const renderNow = () => {
      rafId = null;
      if (disposed) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;

      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
      renderer.render(rootScene, camera);

      if (stateRef.current?.showAxes && w >= 120 && h >= 120) {
        const gizmoSize = 84;
        const margin = 14;
        gizmoCamera.position.set(0, 0, 4).applyQuaternion(camera.quaternion);
        gizmoCamera.quaternion.copy(camera.quaternion);
        renderer.clearDepth();
        renderer.setScissorTest(true);
        renderer.setViewport(w - gizmoSize - margin, margin, gizmoSize, gizmoSize);
        renderer.setScissor(w - gizmoSize - margin, margin, gizmoSize, gizmoSize);
        renderer.render(gizmoScene, gizmoCamera);
        renderer.setScissorTest(false);
      }
    };

    const requestRender = () => {
      if (disposed || rafId !== null) return;
      rafId = window.requestAnimationFrame(renderNow);
    };

    const fitCamera = (dirVec: Vec3) => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!shouldRefitForSize(w, h)) return;
      const aspect = w / h;
      const dir = normalizeVec3(dirVec);

      if (projection === "perspective" && (camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
        const perspective = camera as THREE.PerspectiveCamera;
        const fit = fitPerspectiveCamera({ box, fovDeg: perspective.fov, aspect, direction: dir });
        perspective.aspect = aspect;
        perspective.position.set(fit.position[0], fit.position[1], fit.position[2]);
        perspective.near = fit.near;
        perspective.far = fit.far;
        perspective.lookAt(fit.center[0], fit.center[1], fit.center[2]);
        perspective.updateProjectionMatrix();
      } else if (
        projection === "orthographic" &&
        (camera as THREE.OrthographicCamera).isOrthographicCamera
      ) {
        const orthographic = camera as THREE.OrthographicCamera;
        const fit = fitOrthographicCamera({ box, aspect, direction: dir });
        orthographic.left = fit.left;
        orthographic.right = fit.right;
        orthographic.top = fit.top;
        orthographic.bottom = fit.bottom;
        orthographic.near = fit.near;
        orthographic.far = fit.far;
        orthographic.position.set(fit.position[0], fit.position[1], fit.position[2]);
        orthographic.zoom = 1;
        orthographic.lookAt(fit.center[0], fit.center[1], fit.center[2]);
        orthographic.updateProjectionMatrix();
      }

      controls.target.set(
        (box.min[0] + box.max[0]) / 2,
        (box.min[1] + box.max[1]) / 2,
        (box.min[2] + box.max[2]) / 2,
      );
      controls.update();
      requestRender();
    };

    controls.addEventListener("change", requestRender);

    stateRef.current = {
      renderer,
      scene: rootScene,
      camera,
      controls,
      boxHelper: null,
      gizmoScene,
      gizmoCamera,
      showAxes,
      requestRender,
      fitCamera,
    };

    fitCamera([dirX, dirY, dirZ]);

    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (!shouldRefitForSize(w, h)) return;
      renderer.setSize(w, h, false);
      if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
        (camera as THREE.PerspectiveCamera).aspect = w / h;
        camera.updateProjectionMatrix();
      } else {
        fitCamera(directionRef.current);
        return;
      }
      requestRender();
    });
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener("change", requestRender);
      controls.dispose();
      rootScene.remove(modelScene);
      disposeObject3D(gizmoScene);
      if (stateRef.current?.boxHelper) {
        stateRef.current.boxHelper.dispose();
      }
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      stateRef.current = null;
    };
  }, [modelScene, box, maxSpan, projection]);

  // 响应视角按钮切换
  useEffect(() => {
    stateRef.current?.fitCamera([dirX, dirY, dirZ]);
  }, [dirX, dirY, dirZ, viewToken]);

  // 响应坐标轴显示开关
  useEffect(() => {
    if (!stateRef.current) return;
    stateRef.current.showAxes = showAxes;
    stateRef.current.requestRender();
  }, [showAxes]);

  // 响应包围盒辅助框开关
  useEffect(() => {
    const st = stateRef.current;
    if (!st) return;
    if (st.boxHelper) {
      st.scene.remove(st.boxHelper);
      st.boxHelper.dispose();
      st.boxHelper = null;
    }
    if (showBox) {
      const helper = new THREE.Box3Helper(displayBox, 0x4b9cff);
      st.scene.add(helper);
      st.boxHelper = helper;
    }
    st.requestRender();
  }, [showBox, displayBox]);

  return <div ref={hostRef} style={{ width: "100%", height: "100%" }} />;
};

export interface GlbViewerProps {
  /** GLB 的可下载 URL（对象 URL 或文件内容 URL）。 */
  url: string;
  /** 仅用于无障碍描述与错误提示，不影响加载。 */
  fileName?: string;
  className?: string;
  /**
   * 按扩展名/MIME 得到的「这不是 GLB」的提示。
   * 内容优先：真加载出来是 GLB 就正常预览；内容确实不是 GLB 时用这句话解释原因。
   */
  formatHint?: string;
}

const GlbViewer: React.FC<GlbViewerProps> = ({ url, fileName, className, formatHint }) => {
  useRouteStylesheet("workspace-pages.css");
  const [loadState, setLoadState] = useState<LoadState>({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [projection, setProjection] = useState<GlbProjection>("perspective");
  const [showAxes, setShowAxes] = useState(true);
  const [showBox, setShowBox] = useState(false);
  const [directionState, setDirectionState] = useState<{ dir: Vec3; token: number }>({
    dir: STANDARD_VIEWS.iso as unknown as Vec3,
    token: 0,
  });

  useEffect(() => {
    let cancelled = false;
    let loadedScene: THREE.Object3D | null = null;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    setLoadState({ phase: "loading" });

    loadGlbFromUrl(url, controller ? { signal: controller.signal } : undefined).then((result) => {
      if (cancelled) {
        if (result.ok) disposeObject3D(result.scene);
        return;
      }
      if (!result.ok) {
        const error =
          result.error.code === "invalid_glb" && formatHint
            ? { ...result.error, message: formatHint }
            : result.error;
        setLoadState({ phase: "error", error });
        return;
      }
      if (!hasRenderableMesh(result.scene)) {
        disposeObject3D(result.scene);
        setLoadState({ phase: "empty" });
        return;
      }
      loadedScene = result.scene;
      setLoadState({ phase: "ready", scene: result.scene });
    });

    return () => {
      cancelled = true;
      controller?.abort();
      if (loadedScene) disposeObject3D(loadedScene);
    };
  }, [url, attempt, formatHint]);

  const scene = loadState.phase === "ready" ? loadState.scene : null;

  const box = useMemo<Box3Like>(() => {
    if (!scene) return { min: [-1, -1, -1], max: [1, 1, 1] };
    return toBox3Like(new THREE.Box3().setFromObject(scene));
  }, [scene]);

  const maxSpan = useMemo(() => Math.max(boxMaxSpan(box), 1), [box]);

  // 包围盒辅助框外扩一点：与网格完全重合时线会被面吃掉（看起来像没画）。
  const displayBox = useMemo(
    () => box3From(box).expandByScalar(maxSpan * 0.015),
    [box, maxSpan],
  );

  const applyView = (dir: Vec3) => {
    setDirectionState((previous) => ({ dir, token: previous.token + 1 }));
  };

  const retry = () => setAttempt((value) => value + 1);

  const body = (() => {
    if (loadState.phase === "loading") {
      return <GlbViewerStatus kind="loading" message="正在加载 3D 模型…" />;
    }
    if (loadState.phase === "error") {
      return (
        <GlbViewerStatus
          kind="error"
          message={loadState.error.message}
          detail={`${glbErrorCodeLabel(loadState.error.code)}${
            fileName ? ` · ${fileName}` : ""
          }`}
          code={loadState.error.code}
          onRetry={retry}
        />
      );
    }
    if (loadState.phase === "empty") {
      return (
        <GlbViewerStatus
          kind="empty"
          detail="文件能解析，但里面没有网格（可能只有相机/空节点）。如果文件还在写入，可以重新加载。"
          onRetry={retry}
        />
      );
    }
    return null;
  })();

  return (
    <div
      className={`glb-viewer${className ? ` ${className}` : ""}`}
      data-hook="glb-viewer"
      data-state={loadState.phase}
      data-projection={projection}
      aria-label={fileName ? `3D 预览：${fileName}` : "3D 预览"}
    >
      <div className="glb-viewer__toolbar" role="toolbar" aria-label="3D 预览控制">
        <div className="glb-viewer__group">
          <button
            type="button"
            className="glb-viewer__button"
            aria-pressed={projection === "perspective"}
            onClick={() => setProjection("perspective")}
            disabled={loadState.phase !== "ready"}
          >
            透视
          </button>
          <button
            type="button"
            className="glb-viewer__button"
            aria-pressed={projection === "orthographic"}
            onClick={() => setProjection("orthographic")}
            disabled={loadState.phase !== "ready"}
          >
            正交
          </button>
        </div>

        <div className="glb-viewer__group" role="group" aria-label="标准视角">
          <span className="glb-viewer__label">视角</span>
          {VIEW_BUTTONS.map((view) => (
            <button
              key={view.key}
              type="button"
              className="glb-viewer__button"
              onClick={() => applyView(STANDARD_VIEWS[view.key] as unknown as Vec3)}
              disabled={loadState.phase !== "ready"}
            >
              {view.label}
            </button>
          ))}
        </div>

        <div className="glb-viewer__group" role="group" aria-label="辅助显示">
          <button
            type="button"
            className="glb-viewer__button"
            aria-pressed={showAxes}
            onClick={() => setShowAxes((value) => !value)}
            disabled={loadState.phase !== "ready"}
          >
            坐标轴
          </button>
          <button
            type="button"
            className="glb-viewer__button"
            aria-pressed={showBox}
            onClick={() => setShowBox((value) => !value)}
            disabled={loadState.phase !== "ready"}
          >
            包围盒
          </button>
        </div>

        <div className="glb-viewer__group">
          <button
            type="button"
            className="glb-viewer__button"
            onClick={() => {
              setProjection("perspective");
              applyView(STANDARD_VIEWS.iso as unknown as Vec3);
            }}
            disabled={loadState.phase !== "ready"}
          >
            重置视角
          </button>
        </div>
      </div>

      <div className="glb-viewer__canvas">
        {body ??
          (scene ? (
            <NativeThreeCanvas
              modelScene={scene}
              box={box}
              displayBox={displayBox}
              maxSpan={maxSpan}
              projection={projection}
              showAxes={showAxes}
              showBox={showBox}
              direction={directionState.dir}
              viewToken={directionState.token}
            />
          ) : null)}

        {loadState.phase === "ready" ? (
          <>
            <span className="glb-viewer__hint glb-viewer__hint--desktop">
              拖动旋转 · 滚轮缩放 · 右键平移
            </span>
            <span className="glb-viewer__hint glb-viewer__hint--touch">
              单指旋转 · 双指缩放/平移
            </span>
            <span className="glb-viewer__badge">
              {projection === "perspective" ? "透视投影" : "正交投影"}
            </span>
          </>
        ) : null}
      </div>
    </div>
  );
};

export default GlbViewer;
