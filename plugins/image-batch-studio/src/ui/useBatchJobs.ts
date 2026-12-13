import { useEffect, useState } from "react";
import type { GifOptions, ImageJobSettings, MergeImagesOptions, ProcessResult, SourceFile } from "../shared/types";
import { buildModuleJobSettings, isImageProcessingModule, type ModuleId } from "../shared/module-jobs";
import { modules } from "./WorkbenchHeader";

interface BatchInputs {
  active: ModuleId;
  settings: ImageJobSettings;
  imageFiles: SourceFile[];
  pdfFiles: SourceFile[];
  selectedFile?: SourceFile;
  mergeOptions: MergeImagesOptions;
  gifOptions: GifOptions;
  setShowFileTray: (visible: boolean) => void;
  setShowResults: (visible: boolean) => void;
}

export function useBatchJobs({
  active, settings, imageFiles, pdfFiles, selectedFile, mergeOptions, gifOptions, setShowFileTray, setShowResults
}: BatchInputs) {
  const notify = (message: string) => window.ztools?.showNotification?.(message);
  const [results, setResults] = useState<ProcessResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");

  useEffect(() => {
    const onProgress = (event: Event) => {
      const custom = event as CustomEvent<{ completed: number; total: number }>;
      setProgress(`${custom.detail.completed}/${custom.detail.total}`);
    };
    window.addEventListener("image-batch-progress", onProgress);
    return () => window.removeEventListener("image-batch-progress", onProgress);
  }, []);

  async function processSelectedImageModule() {
    if (!isImageProcessingModule(active)) return;
    if (imageFiles.length === 0) return notify("没有可处理图片");
    setBusy(true);
    setProgress(`0/${imageFiles.length}`);
    setResults([]);
    setShowFileTray(false);
    setShowResults(true);
    try {
      const jobSettings = buildModuleJobSettings(active, settings, selectedFile);
      const processed = await window.services.processImages(
        imageFiles.map((file) => file.path),
        jobSettings
      );
      setResults(processed);
      const okCount = processed.filter((item) => item.ok).length;
      const strippedLarger = processed.filter((item) => item.ok && item.metadataStrippedLarger).length;
      notify(
        strippedLarger > 0
          ? `${activeModuleLabel()}已完成 ${okCount}/${processed.length}，其中 ${strippedLarger} 张为移除元数据体积略增`
          : `${activeModuleLabel()}已完成 ${okCount}/${processed.length}`
      );
    } catch (error) {
      showOperationError(selectedFile?.path ?? "", error);
    } finally {
      setBusy(false);
    }
  }

  async function runActiveModule() {
    if (isImageProcessingModule(active)) return processSelectedImageModule();
    const inputs = active === "pdf" ? pdfFiles : imageFiles;
    if (inputs.length < 2) return notify(active === "pdf" ? "至少选择 2 个 PDF" : "至少选择 2 张图片");
    const ext = active === "pdf" ? "pdf" : active === "merge" ? "png" : "gif";
    const name = active === "gif" ? "motion" : "merged";
    try {
      const output = await window.services.savePath(`${settings.output.directory}/${name}.${ext}`, [ext]);
      if (!output) return;
      const paths = inputs.map((file) => file.path);
      setBusy(true);
      setProgress("");
      setResults([]);
      setShowFileTray(false);
      setShowResults(true);
      const outputPath = active === "pdf"
        ? await window.services.mergePdfs(paths, output)
        : active === "merge"
          ? await window.services.mergeImages(paths, output, mergeOptions)
          : await window.services.createGif(paths, output, gifOptions);
      setResults([{ inputPath: paths[0], outputPath, ok: true }]);
      notify(active === "pdf" ? "PDF 已合并" : active === "merge" ? "图片已合并" : "GIF 已合成");
    } catch (error) {
      showOperationError(inputs[0].path, error);
    } finally {
      setBusy(false);
    }
  }

  function canRunActiveModule() {
    if (active === "pdf") return pdfFiles.length >= 2;
    if (active === "merge" || active === "gif") return imageFiles.length >= 2;
    return imageFiles.length > 0;
  }

  function activeModuleLabel() {
    return modules.find((module) => module.id === active)?.label ?? "当前模块";
  }

  function showOperationError(inputPath: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setResults([{ inputPath, outputPath: "", ok: false, error: message }]);
    notify(message);
  }

  return { results, setResults, busy, progress, runActiveModule, canRunActiveModule };
}
