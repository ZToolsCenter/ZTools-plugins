import {
  BadgeCheck, ChevronDown, ChevronUp, Check, FileImage, FilePlus2, FolderOpen,
  ImagePlus, List, Loader2, PanelRight, ScanLine, Trash2
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  GifOptions, ImageJobSettings, MergeImagesOptions,
  SharpRuntimeProgress, SharpRuntimeStatus, SourceFile
} from "../shared/types";
import type { ModuleId } from "../shared/module-jobs";
import { defaultShareSettings } from "../shared/share-card";
import { ManualCropEditor } from "./ManualCropEditor";
import { useBatchJobs } from "./useBatchJobs";
import { WorkbenchHeader } from "./WorkbenchHeader";
import { ModuleControls } from "./ModuleControls";
import { Select, Toggle } from "./ControlFields";
import { SharePreview } from "./SharePreview";
import { basename, shortPath } from "./path-display";
import { mergeImageJobSettings } from "./settings";

const outputNamingOptions = [
  { value: "{name}-{index}.{ext}", label: "序号" },
  { value: "{name}.{ext}", label: "原名" },
  { value: "{name}-done.{ext}", label: "完成" }
];

const defaultSettings = (): ImageJobSettings => ({
  output: {
    directory: window.services?.getDefaultOutputDirectory?.() ?? "",
    namingPattern: "{name}-{index}.{ext}",
    overwrite: false
  },
  format: { type: "webp", quality: 82, keepMetadata: false },
  compression: { quality: 82, keepMetadata: false },
  resize: { mode: "fit", width: 1600, withoutEnlargement: true },
  watermark: {
    enabled: false,
    kind: "text",
    text: "ZTools",
    position: "southeast",
    opacity: 0.72,
    fontSize: 32,
    color: "#ffffff",
    margin: 24,
    rotation: 0
  },
  border: { enabled: false, width: 12, color: "#7dd3fc" },
  rounded: { enabled: false, radius: 24 },
  share: defaultShareSettings(),
  rotate: 0
});

const defaultMerge: MergeImagesOptions = {
  layout: "vertical",
  columns: 3,
  gap: 12,
  background: "#ffffff"
};

const defaultGif: GifOptions = {
  width: 640,
  height: 480,
  delayMs: 120,
  loop: 0,
  background: "#ffffff"
};

function rendererHostIsSupported() {
  if (!window.ztools) return true;
  try {
    return window.services?.hostCompatibility?.().supported === true;
  } catch {
    return false;
  }
}

export function App() {
  if (!rendererHostIsSupported()) {
    return <main className="app-shell"><section className="workspace"><p className="dropdown-empty">当前 ZTools 版本过低或无法识别（最低支持 2.4.0）。为了获得更完整、稳定的体验，请升级后再使用图片批处理。</p></section></main>;
  }
  return <ImageBatchWorkbench />;
}

function ImageBatchWorkbench() {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [active, setActive] = useState<ModuleId>("compress");
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [settings, setSettings] = useState<ImageJobSettings>(() => {
    const saved = window.ztools?.dbStorage?.getItem?.("image-batch-settings");
    return mergeImageJobSettings(defaultSettings(), saved);
  });
  const [mergeOptions, setMergeOptions] = useState<MergeImagesOptions>(defaultMerge);
  const [gifOptions, setGifOptions] = useState<GifOptions>(defaultGif);
  const [dropActive, setDropActive] = useState(false);
  const [showFileTray, setShowFileTray] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<SharpRuntimeStatus>({
    state: "checking",
    version: "",
    target: "",
    downloadBytes: 0
  });
  const [runtimeProgress, setRuntimeProgress] = useState<SharpRuntimeProgress | undefined>();

  const imageFiles = useMemo(() => files.filter((file) => file.type === "image"), [files]);
  const pdfFiles = useMemo(() => files.filter((file) => file.type === "pdf"), [files]);
  const selectedFile = useMemo(
    () => imageFiles.find((file) => file.path === selectedPath) ?? imageFiles[0],
    [imageFiles, selectedPath]
  );
  const { results, setResults, busy, progress, runActiveModule, canRunActiveModule } = useBatchJobs({
    active, settings, imageFiles, pdfFiles, selectedFile, mergeOptions, gifOptions, setShowFileTray, setShowResults
  });
  const successfulResults = results.filter((item) => item.ok).length;
  const filesOpen = showFileTray && files.length > 0;
  const resultsOpen = showResults || busy;

  useEffect(() => {
    const onEnter = (event: Event) => {
      const custom = event as CustomEvent<{ files: SourceFile[]; action?: { code?: string } }>;
      if (custom.detail.action?.code === "share-card") setActive("share");
      addFiles(custom.detail.files);
    };
    const onRuntimeProgress = (event: Event) => {
      const custom = event as CustomEvent<SharpRuntimeProgress>;
      setRuntimeProgress(custom.detail);
      setRuntimeStatus((current) => ({ ...current, state: "installing", error: undefined }));
    };
    const onRuntimeStatus = (event: Event) => {
      const custom = event as CustomEvent<SharpRuntimeStatus>;
      setRuntimeStatus(custom.detail);
      if (custom.detail.state !== "installing") setRuntimeProgress(undefined);
    };
    window.addEventListener("image-batch-enter", onEnter);
    if (window.services?.isShareEntry?.()) setActive("share");
    window.addEventListener("image-batch-runtime-progress", onRuntimeProgress);
    window.addEventListener("image-batch-runtime-status", onRuntimeStatus);
    window.services?.runtimeStatus?.().then(setRuntimeStatus).catch((error) => {
      setRuntimeStatus((current) => ({ ...current, state: "error", error: errorMessage(error) }));
    });
    return () => {
      window.removeEventListener("image-batch-enter", onEnter);
      window.removeEventListener("image-batch-runtime-progress", onRuntimeProgress);
      window.removeEventListener("image-batch-runtime-status", onRuntimeStatus);
    };
  }, []);

  useEffect(() => {
    window.ztools?.dbStorage?.setItem?.("image-batch-settings", settings);
  }, [settings]);

  useEffect(() => {
    if (!selectedPath && imageFiles.length > 0) {
      setSelectedPath(imageFiles[0].path);
      return;
    }
    if (selectedPath && !imageFiles.some((file) => file.path === selectedPath)) {
      setSelectedPath(imageFiles[0]?.path ?? "");
    }
  }, [imageFiles, selectedPath]);

  function addFiles(nextFiles: SourceFile[]) {
    setFiles((current) => {
      const byPath = new Map(current.map((file) => [file.path, file]));
      for (const file of nextFiles) byPath.set(file.path, file);
      return Array.from(byPath.values());
    });
    const meta = nextFiles as SourceFile[] & { truncated?: boolean; skippedCount?: number };
    const skippedCount = meta.skippedCount ?? 0;
    if (meta.truncated && skippedCount > 0) {
      notify(`文件夹内容较多，已按上限导入部分文件，并跳过 ${skippedCount} 个不支持或无法解析的文件`);
    } else if (meta.truncated) {
      notify("文件夹内容较多，已按上限导入部分文件");
    } else if (skippedCount > 0) {
      notify(`已跳过 ${skippedCount} 个不支持或无法解析的文件`);
    }
  }

  async function chooseFiles() {
    try {
      addFiles(await window.services.chooseFiles());
    } catch (error) {
      notify(errorMessage(error));
    }
  }

  async function captureScreen() {
    try {
      const captured = await window.services.captureScreen();
      addFiles(captured);
      if (captured.length) setSelectedPath(captured[0].path);
    }
    catch (error) { notify(errorMessage(error)); }
  }

  async function dragResult(event: React.DragEvent, outputPath: string) {
    event.preventDefault();
    try { await window.services.startDrag(outputPath); }
    catch (error) { notify(errorMessage(error)); }
  }

  async function installRuntime() {
    setRuntimeStatus((current) => ({ ...current, state: "installing", error: undefined }));
    try {
      const status = await window.services.installRuntime();
      setRuntimeStatus(status);
      if (status.state === "ready") notify("图像运行组件已安装");
      else notify(status.error || "图像运行组件安装失败");
    } catch (error) {
      const message = errorMessage(error);
      setRuntimeStatus((current) => ({ ...current, state: "error", error: message }));
      notify(message);
    } finally {
      setRuntimeProgress(undefined);
    }
  }

  async function chooseOutputDirectory() {
    const directory = await window.services.chooseDirectory();
    if (directory) {
      setSettings((current) => ({ ...current, output: { ...current.output, directory } }));
    }
  }

  async function chooseWatermarkImage() {
    const selected = await window.services.chooseWatermarkImage();
    if (selected) {
      setSettings((current) => ({
        ...current,
        watermark: {
          ...current.watermark!,
          enabled: true,
          kind: "image",
          imagePath: selected.imagePath,
          previewUrl: selected.previewUrl
        }
      }));
    }
  }

  async function onDrop(event: React.DragEvent) {
    event.preventDefault();
    setDropActive(false);
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.services.getPathForFile(file))
      .filter(Boolean);
    try {
      addFiles(await window.services.resolveFiles(paths));
    } catch (error) {
      notify(errorMessage(error));
    }
  }

  function removeFile(filePath: string) {
    setFiles((current) => current.filter((file) => file.path !== filePath));
    if (selectedPath === filePath) setSelectedPath("");
    if (files.length <= 1) setShowFileTray(false);
  }

  function clearFiles() {
    setFiles([]);
    setSelectedPath("");
    setResults([]);
    setShowFileTray(false);
    setShowResults(false);
  }

  function toggleFilesDropdown() {
    setShowFileTray((current) => !current);
    setShowResults(false);
  }

  function toggleResultsDropdown() {
    setShowResults((current) => !current);
    setShowFileTray(false);
  }

  function updateSettings(patch: Partial<ImageJobSettings>) {
    setSettings((current) => ({ ...current, ...patch }));
  }

  function updateOutput<K extends keyof ImageJobSettings["output"]>(key: K, value: ImageJobSettings["output"][K]) {
    setSettings((current) => ({ ...current, output: { ...current.output, [key]: value } }));
  }

  return (
    <main
      className={`app-shell ${dropActive ? "is-drop" : ""}`}
      onDrop={onDrop}
      onDragOver={(event) => {
        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
    >
      <section className="workspace">
        <div className="workspace-head">
          <div className="workspace-tools">
            <button className="output-target" onClick={chooseOutputDirectory} title={settings.output.directory}>
              <FolderOpen size={15} />
              <span>输出到</span>
              <strong>{shortPath(settings.output.directory)}</strong>
            </button>
            <div className="output-options">
              <Select
                label="命名"
                value={settings.output.namingPattern}
                options={outputNamingOptions}
                onChange={(namingPattern) => updateOutput("namingPattern", namingPattern)}
              />
              {active === "share" ? <span className="safe-copy">另存 PNG</span> : <Toggle label="覆盖" checked={settings.output.overwrite} onChange={(overwrite) => updateOutput("overwrite", overwrite)} />}
            </div>
          </div>
          <div className="workspace-actions">
            <button className="primary" onClick={chooseFiles}>
              <FilePlus2 size={16} />
              导入
            </button>
            {window.services.canCaptureScreen() && <button onClick={captureScreen} title="截图导入（ZTools 3.2.0）"><ScanLine size={16} />截图</button>}
            <button onClick={clearFiles} title="清空列表">
              <Trash2 size={16} />
            </button>
            <button
              className={`toggle-button ${filesOpen ? "active" : ""}`}
              onClick={toggleFilesDropdown}
              disabled={files.length === 0}
              aria-pressed={filesOpen}
              title="文件列表"
            >
              <List size={15} />
              列表 {files.length}
              {filesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            <button
              className={`toggle-button ${resultsOpen ? "active" : ""}`}
              onClick={toggleResultsDropdown}
              disabled={!busy && results.length === 0}
              aria-pressed={resultsOpen}
              title="处理结果"
            >
              <PanelRight size={15} />
              结果 {successfulResults}
              {resultsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            <button className="primary run-button" onClick={runActiveModule} disabled={busy || !canRunActiveModule()}>
              {busy ? <Loader2 className="spin" size={16} /> : <BadgeCheck size={16} />}
              {active === "share" ? "导出" : "执行"}
            </button>
          </div>
          {filesOpen && (
            <div className="workspace-dropdown file-dropdown" aria-label="已导入文件">
              <div className="dropdown-title">
                <strong>已导入</strong>
                <span>{files.length} 个文件</span>
              </div>
              <div className="dropdown-list">
                {files.map((file) => (
                  <div key={file.path} className={`file-row ${file.path === selectedFile?.path ? "active" : ""}`}>
                    <button
                      className="file-select"
                      onClick={() => file.type === "image" && setSelectedPath(file.path)}
                      disabled={file.type !== "image"}
                    >
                      <FileImage size={16} />
                      <span>{file.name}</span>
                      <small>{file.type === "image" ? `${file.width ?? "-"}×${file.height ?? "-"}` : "PDF"}</small>
                    </button>
                    <button className="file-remove" onClick={() => removeFile(file.path)} aria-label={`移除 ${file.name}`}>
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {resultsOpen && (
            <div className="workspace-dropdown result-dropdown" aria-label="处理结果">
              <div className="dropdown-title">
                <strong>{busy ? `处理中 ${progress}` : "处理结果"}</strong>
                <span>{successfulResults}/{results.length || imageFiles.length || pdfFiles.length || 0}</span>
              </div>
              <div className="dropdown-list">
                {results.length === 0 ? (
                  <div className="dropdown-empty">{busy ? "等待输出..." : "暂无结果"}</div>
                ) : (
                  results.map((result) => (
                    <button key={`${result.inputPath}-${result.outputPath}`} className="result-row" draggable={Boolean(result.outputPath && window.services.canStartDrag())} onDragStart={(event) => result.outputPath && void dragResult(event, result.outputPath)} onClick={() => result.outputPath && window.services.reveal(result.outputPath)}>
                      {result.ok ? <Check size={14} /> : <PanelRight size={14} />}
                      <span title={result.metadataStrippedLarger ? "已移除 EXIF/GPS 等元数据，输出比原图略大" : undefined}>
                        {result.ok ? basename(result.outputPath) : result.error}
                        {result.metadataStrippedLarger && <em className="result-note"> · 已去元数据，体积略增</em>}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        <div className={`workspace-body ${files.length > 0 ? "has-files" : "is-empty"}`}>
          <div className="preview-pane">
            <div className="preview-surface">
              {active === "share" && selectedFile ? (
                <SharePreview file={selectedFile} settings={settings.share!} />
              ) : active === "manual" && selectedFile ? (
                <ManualCropEditor
                  file={selectedFile}
                  crop={settings.crop}
                  onChange={(crop) => updateSettings({ crop })}
                />
              ) : selectedFile ? (
                <img
                  className="preview-image"
                  src={selectedFile.previewUrl || window.services.fileUrl(selectedFile.path)}
                  alt=""
                />
              ) : (
                <div className="preview-empty">
                  <ImagePlus size={34} />
                  <span>{active === "share" ? "拖入截图或图片" : "拖入图片或 PDF"}</span>
                  {active === "share" && <button onClick={chooseFiles}><FilePlus2 size={15} />选择图片</button>}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="controls">
        <WorkbenchHeader
          imageCount={imageFiles.length} pdfCount={pdfFiles.length} successfulResults={successfulResults}
          runtimeStatus={runtimeStatus} runtimeProgress={runtimeProgress} installRuntime={installRuntime}
          active={active} setActive={setActive}
        />
        <ModuleControls
          active={active} settings={settings} selectedFile={selectedFile}
          updateSettings={updateSettings} chooseWatermarkImage={chooseWatermarkImage}
          gifOptions={gifOptions} setGifOptions={setGifOptions}
          mergeOptions={mergeOptions} setMergeOptions={setMergeOptions}
          runActiveModule={runActiveModule} canRun={!busy && canRunActiveModule()}
        />
      </section>
    </main>
  );
}

function notify(message: string) {
  window.ztools?.showNotification?.(message);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
