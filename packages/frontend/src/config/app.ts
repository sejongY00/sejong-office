/** 본 프로젝트 소스 저장소. 공개 후 URL 채우기. 비우면 푸터에서 링크 숨김 */
export const APP_GIT_URL = "https://github.com/sejongY00/sejong-office";

/** 최신 데스크톱 앱 릴리즈 다운로드 페이지 (GitHub Releases latest) */
export const APP_LATEST_RELEASE_URL = `${APP_GIT_URL}/releases/latest`;

/** 온라인 웹 버전 주소 (다이어그램·뷰어·도구 전체 지원) */
export const APP_WEB_URL = "https://office.sejong.dev";

/**
 * Browser-only office editor (ranuts/document, OnlyOffice + x2t WASM), embedded by iframe.
 * Built by sejongY00/document onto GitHub Pages at a domain root (ranuts uses root-absolute
 * paths such as /sdkjs/…, so a /office-editor/ sub-path breaks conversion). Override with
 * VITE_OFFICE_EDITOR_URL (trailing slash).
 */
export const OFFICE_EDITOR_URL: string =
  import.meta.env.VITE_OFFICE_EDITOR_URL || "https://editor.sejong.dev/";

/**
 * Browser-only HWP/HWPX editor (rhwp-studio), embedded by @rhwp/editor iframe.
 * Built by sejongY00/rhwp onto GitHub Pages at /rhwp/. Override with
 * VITE_RHWP_STUDIO_URL (trailing slash).
 */
export const RHWP_STUDIO_URL: string =
  import.meta.env.VITE_RHWP_STUDIO_URL || "https://sejongy00.github.io/rhwp/";

export const APP_NAME = "sejong-office";

export const APP_DISPLAY_NAME = "Sejong Office";

export type DiagramKind = "excalidraw" | "mermaid" | "drawio";
export type ViewerKind = "cad" | "model3d" | "illustrator" | "photoshop" | "markdown" | "iwork";
export type ToolKind = "scanner" | "imageedit";

const DIAGRAM_EXTENSION_KIND: Record<string, DiagramKind> = {
  excalidraw: "excalidraw",
  mmd: "mermaid",
  mermaid: "mermaid",
  drawio: "drawio",
  xml: "drawio",
};

/** Image files opened in the document scanner tool. */
export const SCANNER_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
]);

const TOOL_EXTENSION_KIND: Record<string, ToolKind> = {
  png: "scanner",
  jpg: "scanner",
  jpeg: "scanner",
  webp: "scanner",
  gif: "scanner",
  bmp: "scanner",
  ico: "imageedit",
};

/** Online3DViewer import formats (+ zip container). */
export const MODEL3D_EXTENSIONS = [
  "3dm",
  "3ds",
  "3mf",
  "amf",
  "bim",
  "brp",
  "brep",
  "dae",
  "fbx",
  "fcstd",
  "gltf",
  "glb",
  "ifc",
  "igs",
  "iges",
  "stp",
  "step",
  "stl",
  "obj",
  "off",
  "ply",
  "wrl",
  "zip",
] as const;

const VIEWER_EXTENSION_KIND: Record<string, ViewerKind> = {
  dxf: "cad",
  dwg: "cad",
  ai: "illustrator",
  psd: "photoshop",
  md: "markdown",
  markdown: "markdown",
  mdown: "markdown",
  pages: "iwork",
  numbers: "iwork",
  key: "iwork",
  ...Object.fromEntries(
    MODEL3D_EXTENSIONS.map((ext) => [ext, "model3d" as const]),
  ),
};

/** Apple iWork — client-side iwork-viewer (Pages / Numbers / Keynote) */
export const IWORK_EXTENSIONS = new Set(["pages", "numbers", "key"]);

/** HWP/HWPX — client-side rhwp */
export const HWP_EXTENSIONS = new Set(["hwp", "hwpx"]);

/** Office/PDF — ranuts/document (in-browser ONLYOFFICE) */
export const OFFICE_EXTENSIONS = new Set([
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "doc",
  "xls",
  "ppt",
  "rtf",
  "txt",
  "pdf",
  "csv",
  "dotx",
  "xltx",
  "potx",
]);

export function extensionOf(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx < 0) return "";
  return filename.slice(idx + 1).toLowerCase();
}

export function isIwork(filename: string): boolean {
  return IWORK_EXTENSIONS.has(extensionOf(filename));
}

export function isHwp(filename: string): boolean {
  return HWP_EXTENSIONS.has(extensionOf(filename));
}

export function isOffice(filename: string): boolean {
  return OFFICE_EXTENSIONS.has(extensionOf(filename));
}

export function diagramKindFor(filename: string): DiagramKind | null {
  return DIAGRAM_EXTENSION_KIND[extensionOf(filename)] ?? null;
}

export function viewerKindFor(filename: string): ViewerKind | null {
  return VIEWER_EXTENSION_KIND[extensionOf(filename)] ?? null;
}

export function toolKindFor(filename: string): ToolKind | null {
  return TOOL_EXTENSION_KIND[extensionOf(filename)] ?? null;
}

export function isScannerImage(filename: string): boolean {
  return SCANNER_EXTENSIONS.has(extensionOf(filename));
}
