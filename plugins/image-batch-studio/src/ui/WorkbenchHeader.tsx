import {
  Blend, Box, ChevronsUpDown, Crop, Download, FileArchive, FileImage, GalleryHorizontalEnd,
  ImageDown, Layers3, PanelsTopLeft, RotateCcw, Scissors, Settings2, SquareRoundCorner
} from "lucide-react";
import type { ModuleId } from "../shared/module-jobs";
import type { SharpRuntimeProgress, SharpRuntimeStatus } from "../shared/types";

export const modules: Array<{ id: ModuleId; label: string; icon: typeof FileImage }> = [
  { id: "share", label: "截图美化", icon: PanelsTopLeft },
  { id: "compress", label: "压缩", icon: ImageDown },
  { id: "watermark", label: "水印", icon: Blend },
  { id: "format", label: "转换", icon: ChevronsUpDown },
  { id: "resize", label: "尺寸", icon: Settings2 },
  { id: "crop", label: "裁剪", icon: Crop },
  { id: "rotate", label: "旋转", icon: RotateCcw },
  { id: "border", label: "边框", icon: Box },
  { id: "round", label: "圆角", icon: SquareRoundCorner },
  { id: "pdf", label: "PDF", icon: FileArchive },
  { id: "merge", label: "拼图", icon: Layers3 },
  { id: "gif", label: "GIF", icon: GalleryHorizontalEnd },
  { id: "manual", label: "手裁", icon: Scissors }
];

interface HeaderProps {
  imageCount: number;
  pdfCount: number;
  successfulResults: number;
  runtimeStatus: SharpRuntimeStatus;
  runtimeProgress?: SharpRuntimeProgress;
  installRuntime: () => Promise<void>;
  active: ModuleId;
  setActive: (id: ModuleId) => void;
}

export function WorkbenchHeader({
  imageCount, pdfCount, successfulResults, runtimeStatus, runtimeProgress, installRuntime, active, setActive
}: HeaderProps) {
  return (
    <>
      <div className="control-head">
        <div className="brand-row">
          <img src="./logo.svg" alt="" className="brand-mark" />
          <div className="brand-copy">
            <h1>图片批处理</h1>
            <div className="metrics" aria-label="导入统计">
              <span>{imageCount} 图片</span>
              <span>{pdfCount} PDF</span>
              <span>{successfulResults} 输出</span>
            </div>
          </div>
        </div>
        <div className={`runtime-status runtime-status--${runtimeStatus.state}`}>
          <span className="runtime-dot" aria-hidden="true" />
          <div className="runtime-copy">
            <strong>{runtimeStatusLabel(runtimeStatus)}</strong>
            <small>
              {runtimeStatus.state === "installing"
                ? `${runtimeProgress?.percent ?? 0}%`
                : runtimeStatus.error || runtimeStatus.target}
            </small>
          </div>
          {runtimeStatus.state === "installing" ? (
            <div className="runtime-progress" aria-label="运行组件下载进度">
              <span style={{ width: `${runtimeProgress?.percent ?? 0}%` }} />
            </div>
          ) : runtimeStatus.state !== "ready" && runtimeStatus.state !== "checking" && runtimeStatus.state !== "unsupported" ? (
            <button className="runtime-install-button" onClick={installRuntime}>
              <Download size={14} />
              {formatBytes(runtimeStatus.downloadBytes)}
            </button>
          ) : null}
        </div>
      </div>

      <nav className="module-grid">
        {modules.map((module) => {
          const Icon = module.icon;
          return (
            <button key={module.id} data-module={module.id} aria-pressed={active === module.id} className={active === module.id ? "active" : ""} onClick={() => setActive(module.id)}>
              <Icon size={15} />
              {module.label}
            </button>
          );
        })}
      </nav>
    </>
  );
}

function formatBytes(bytes: number) {
  if (!bytes) return "安装";
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function runtimeStatusLabel(status: SharpRuntimeStatus) {
  if (status.state === "checking") return "检查运行组件";
  if (status.state === "installing") return "安装运行组件";
  if (status.state === "ready") return `运行组件 ${status.version}`;
  if (status.state === "unsupported") return "当前平台不支持";
  if (status.state === "error") return "运行组件异常";
  return "需要运行组件";
}
