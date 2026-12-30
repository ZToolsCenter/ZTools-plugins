import { EditorView } from '@codemirror/view';

type PosAtCoordsCoords = Parameters<EditorView['posAtCoords']>[0];
type PosAtCoordsImpl = (this: EditorView, coords: PosAtCoordsCoords, precise?: boolean) => number | null;
type PosAndSideImpl = (this: EditorView, coords: PosAtCoordsCoords, precise?: boolean) => { pos: number; assoc: -1 | 1 } | null;

let installed = false;

/** 编辑器已完成布局（在文档中且占位非空）时才允许做「坐标 → 文档位置」换算 */
function hasLayout(view: EditorView): boolean {
  const dom = view.dom;
  if (!dom || !dom.isConnected) return false;
  // 被移出文档、display:none 或高度塌陷时都没有可测量的矩形
  const rect = dom.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 修 CodeMirror 在「编辑器不可见」时做坐标换算会崩溃的问题。
 *
 * `@codemirror/view` 的 InlineCoordsScan 在所有 tile 都拿不到 client rects 时
 * （元素被移出文档、display:none、高度为 0）会走
 * `return { i: positions[0], after: false }`，把字符偏移当成子节点下标返回；
 * 随后 `tile.children[scan.i]` 为 undefined，`child.isText()` 抛
 * “Cannot read properties of undefined (reading 'isText')”。
 *
 * 本应用用 KeepAlive 缓存编辑器页签：切到 Git/控制台后编辑器 DOM 会被移出文档，
 * 而 hover tooltip（300ms 延时）、自动补全、拖拽等回调仍可能触发 posAtCoords，
 * 于是随机冒出 window.error 非阻塞错误。
 *
 * 编辑器没有布局时坐标换算本来就没有意义，直接返回 null；
 * CodeMirror 内部调用点都按「没有命中位置」处理 null。
 */
export function installEditorViewPosAtCoordsGuard(): void {
  if (installed) return;
  installed = true;

  const prototype = EditorView.prototype;
  const originalPosAtCoords = prototype.posAtCoords as unknown as PosAtCoordsImpl;
  const originalPosAndSideAtCoords = prototype.posAndSideAtCoords as unknown as PosAndSideImpl;

  prototype.posAtCoords = function (
    this: EditorView,
    coords: PosAtCoordsCoords,
    precise?: boolean,
  ): number | null {
    if (!hasLayout(this)) return null;
    return originalPosAtCoords.call(this, coords, precise);
  } as unknown as EditorView['posAtCoords'];

  prototype.posAndSideAtCoords = function (
    this: EditorView,
    coords: PosAtCoordsCoords,
    precise?: boolean,
  ): { pos: number; assoc: -1 | 1 } | null {
    if (!hasLayout(this)) return null;
    return originalPosAndSideAtCoords.call(this, coords, precise);
  } as unknown as EditorView['posAndSideAtCoords'];
}
