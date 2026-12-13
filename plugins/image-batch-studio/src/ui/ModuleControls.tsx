import { Clipboard, FileArchive, GalleryHorizontalEnd, Layers3 } from "lucide-react";
import { defaultCropForFile, type ModuleId } from "../shared/module-jobs";
import type { GifOptions, ImageFormat, ImageJobSettings, MergeImagesOptions, SourceFile } from "../shared/types";
import {
  ColorInput, CropReadout, Group, NumberInput, PositionGrid, PresetGrid, Range, Segmented,
  Select, SizeReadout, TextInput, Toggle
} from "./ControlFields";
import { ShareControls } from "./ShareControls";

const formats: ImageFormat[] = ["jpeg", "png", "webp", "avif", "heif", "tiff", "gif"];
const compressionPresets = [
  { value: "small", label: "小文件", description: "60" },
  { value: "balanced", label: "均衡", description: "82" },
  { value: "clear", label: "清晰", description: "88" }
];

const resizePresets = [
  { value: "original", label: "原尺寸", description: "不缩放" },
  { value: "wide", label: "宽屏", description: "1920" },
  { value: "social", label: "社媒", description: "1080" },
  { value: "square", label: "方图", description: "1024" }
];

const cropPresets = [
  { value: "full", label: "全图", description: "100%" },
  { value: "square", label: "方形", description: "居中" },
  { value: "top", label: "上半", description: "50%" },
  { value: "left", label: "左半", description: "50%" }
];

const gifSizePresets = [
  { value: "small", label: "小图", description: "480p" },
  { value: "medium", label: "标准", description: "640p" },
  { value: "large", label: "高清", description: "960p" }
];

interface ModuleControlsProps {
  active: ModuleId;
  settings: ImageJobSettings;
  selectedFile?: SourceFile;
  updateSettings: (patch: Partial<ImageJobSettings>) => void;
  chooseWatermarkImage: () => Promise<void>;
  gifOptions: GifOptions;
  setGifOptions: React.Dispatch<React.SetStateAction<GifOptions>>;
  mergeOptions: MergeImagesOptions;
  setMergeOptions: React.Dispatch<React.SetStateAction<MergeImagesOptions>>;
  runActiveModule: () => Promise<void>;
  canRun: boolean;
}

export function ModuleControls({
  active, settings, selectedFile, updateSettings, chooseWatermarkImage,
  gifOptions, setGifOptions, mergeOptions, setMergeOptions, runActiveModule, canRun
}: ModuleControlsProps) {
  function applyCompressionPreset(value: string) {
    const quality = value === "small" ? 60 : value === "clear" ? 88 : 82;
    updateSettings({ compression: { ...settings.compression, quality } });
  }

  function activeCompressionPreset() {
    const quality = settings.compression?.quality ?? 82;
    if (quality <= 66) return "small";
    if (quality >= 86) return "clear";
    return "balanced";
  }

  function applyResizePreset(value: string) {
    if (value === "original") {
      updateSettings({ resize: { mode: "fit", width: 0, height: 0, withoutEnlargement: true } });
      return;
    }
    if (value === "square") {
      updateSettings({ resize: { mode: "cover", width: 1024, height: 1024, withoutEnlargement: true } });
      return;
    }
    const width = value === "social" ? 1080 : 1920;
    updateSettings({ resize: { mode: "long-edge", width, withoutEnlargement: true } });
  }

  function activeResizePreset() {
    const resize = settings.resize;
    if (!resize || (!resize.width && !resize.height)) return "original";
    if (resize.mode === "cover" && resize.width === 1024 && resize.height === 1024) return "square";
    if (resize.width === 1080) return "social";
    if (resize.width === 1920) return "wide";
    return "";
  }

  function applyCropPreset(value: string) {
    const base = defaultCropForFile(selectedFile);
    const width = base.width;
    const height = base.height;
    if (value === "square") {
      const side = Math.min(width, height);
      updateSettings({
        crop: {
          left: Math.round((width - side) / 2),
          top: Math.round((height - side) / 2),
          width: side,
          height: side
        }
      });
      return;
    }
    if (value === "top") {
      updateSettings({ crop: { left: 0, top: 0, width, height: Math.max(1, Math.round(height / 2)) } });
      return;
    }
    if (value === "left") {
      updateSettings({ crop: { left: 0, top: 0, width: Math.max(1, Math.round(width / 2)), height } });
      return;
    }
    updateSettings({ crop: base });
  }

  function applyGifSizePreset(value: string) {
    const size = value === "small" ? { width: 480, height: 360 } : value === "large" ? { width: 960, height: 720 } : { width: 640, height: 480 };
    setGifOptions((current) => ({ ...current, ...size }));
  }

  function activeGifSizePreset() {
    if (gifOptions.width <= 480) return "small";
    if (gifOptions.width >= 900) return "large";
    return "medium";
  }

  return (
    <div className="control-panel" key={active}>
      {active === "share" && (
        <ShareControls value={settings.share!} onChange={(share) => updateSettings({ share })} />
      )}
      {active === "compress" && (
        <Group title="图片压缩">
          <PresetGrid items={compressionPresets} active={activeCompressionPreset()} onPick={applyCompressionPreset} />
          <Range
            label="质量"
            value={settings.compression?.quality ?? 82}
            min={20}
            max={100}
            onChange={(quality) =>
              updateSettings({
                compression: { ...settings.compression, quality }
              })
            }
          />
          {(settings.compression?.quality ?? 82) > 90 && (
            <div className="panel-tip warning">
              质量高于 90 时高频细节开销激增，压缩后文件体积可能反而增大，建议设为 75~88。
            </div>
          )}
          <Toggle
            label="保留元数据"
            checked={Boolean(settings.compression?.keepMetadata ?? settings.format?.keepMetadata)}
            onChange={(keepMetadata) => updateSettings({ compression: { ...settings.compression, keepMetadata } })}
          />
        </Group>
      )}

      {active === "watermark" && (
        <Group title="添加水印">
          <Toggle
            label="启用"
            checked={Boolean(settings.watermark?.enabled)}
            onChange={(enabled) => updateSettings({ watermark: { ...settings.watermark!, enabled } })}
          />
          <Segmented
            value={settings.watermark?.kind ?? "text"}
            options={[
              { value: "text", label: "文字" },
              { value: "image", label: "图片" }
            ]}
            onChange={(kind) => updateSettings({ watermark: { ...settings.watermark!, kind: kind as "text" | "image" } })}
          />
          {settings.watermark?.kind === "text" ? (
            <TextInput
              label="文字"
              value={settings.watermark.text ?? ""}
              onChange={(text) => updateSettings({ watermark: { ...settings.watermark!, text } })}
            />
          ) : (
            <button onClick={chooseWatermarkImage}>
              <Clipboard size={15} />
              选择水印图
            </button>
          )}
          <PositionGrid
            value={settings.watermark?.position ?? "southeast"}
            onChange={(position) => updateSettings({ watermark: { ...settings.watermark!, position } })}
          />
          <Range
            label="透明"
            value={Math.round((settings.watermark?.opacity ?? 0.72) * 100)}
            min={5}
            max={100}
            onChange={(opacity) => updateSettings({ watermark: { ...settings.watermark!, opacity: opacity / 100 } })}
          />
          <NumberInput
            label="字号"
            value={settings.watermark?.fontSize ?? 32}
            min={8}
            max={180}
            onChange={(fontSize) => updateSettings({ watermark: { ...settings.watermark!, fontSize } })}
          />
          <ColorInput
            label="颜色"
            value={settings.watermark?.color ?? "#ffffff"}
            onChange={(color) => updateSettings({ watermark: { ...settings.watermark!, color } })}
          />
        </Group>
      )}

      {active === "format" && (
        <Group title="格式转换">
          <Segmented
            value={settings.format?.type ?? "webp"}
            options={formats.map((format) => ({ value: format, label: format.toUpperCase() }))}
            onChange={(type) => updateSettings({ format: { ...(settings.format ?? { type: "webp" }), type: type as ImageFormat } })}
          />
          <Range
            label="质量"
            value={settings.format?.quality ?? 82}
            min={20}
            max={100}
            onChange={(quality) => updateSettings({ format: { ...(settings.format ?? { type: "webp" }), quality } })}
          />
        </Group>
      )}

      {active === "resize" && (
        <Group title="调整尺寸">
          <PresetGrid items={resizePresets} active={activeResizePreset()} onPick={applyResizePreset} />
          <Select
            label="模式"
            value={settings.resize?.mode ?? "fit"}
            options={[
              { value: "fit", label: "适应" },
              { value: "cover", label: "填充" },
              { value: "contain", label: "留白" },
              { value: "exact", label: "拉伸" },
              { value: "long-edge", label: "长边" },
              { value: "short-edge", label: "短边" }
            ]}
            onChange={(mode) => updateSettings({ resize: { ...(settings.resize ?? { mode: "fit" }), mode: mode as NonNullable<ImageJobSettings["resize"]>["mode"] } })}
          />
          <NumberInput
            label="宽"
            value={settings.resize?.width ?? 0}
            min={0}
            max={12000}
            onChange={(width) => updateSettings({ resize: { ...(settings.resize ?? { mode: "fit" }), width } })}
          />
          <NumberInput
            label="高"
            value={settings.resize?.height ?? 0}
            min={0}
            max={12000}
            onChange={(height) => updateSettings({ resize: { ...(settings.resize ?? { mode: "fit" }), height } })}
          />
          <Toggle
            label="禁止放大"
            checked={settings.resize?.withoutEnlargement ?? true}
            onChange={(withoutEnlargement) => updateSettings({ resize: { ...(settings.resize ?? { mode: "fit" }), withoutEnlargement } })}
          />
        </Group>
      )}

      {active === "crop" && (
        <Group title="图片裁剪">
          <PresetGrid items={cropPresets} active="" onPick={applyCropPreset} />
          <CropReadout crop={settings.crop} />
          <button onClick={() => updateSettings({ crop: undefined })}>清除裁剪</button>
        </Group>
      )}

      {active === "rotate" && (
        <Group title="旋转翻转">
          <Segmented
            value={String(settings.rotate ?? 0)}
            options={[
              { value: "0", label: "0°" },
              { value: "90", label: "90°" },
              { value: "180", label: "180°" },
              { value: "270", label: "270°" }
            ]}
            onChange={(rotate) => updateSettings({ rotate: Number(rotate) })}
          />
          <Segmented
            value={settings.flip ?? "none"}
            options={[
              { value: "none", label: "无" },
              { value: "horizontal", label: "水平" },
              { value: "vertical", label: "垂直" },
              { value: "both", label: "双向" }
            ]}
            onChange={(flip) => updateSettings({ flip: flip === "none" ? undefined : (flip as ImageJobSettings["flip"]) })}
          />
        </Group>
      )}

      {active === "border" && (
        <Group title="添加边框">
          <Toggle
            label="启用"
            checked={Boolean(settings.border?.enabled)}
            onChange={(enabled) => updateSettings({ border: { ...settings.border!, enabled } })}
          />
          <Range label="宽度" value={settings.border?.width ?? 12} min={1} max={80} onChange={(width) => updateSettings({ border: { ...settings.border!, width } })} />
          <ColorInput label="颜色" value={settings.border?.color ?? "#7dd3fc"} onChange={(color) => updateSettings({ border: { ...settings.border!, color } })} />
        </Group>
      )}

      {active === "round" && (
        <Group title="设置圆角">
          <Toggle
            label="启用"
            checked={Boolean(settings.rounded?.enabled)}
            onChange={(enabled) => updateSettings({ rounded: { ...settings.rounded!, enabled } })}
          />
          <Range label="半径" value={settings.rounded?.radius ?? 24} min={1} max={240} onChange={(radius) => updateSettings({ rounded: { ...settings.rounded!, radius } })} />
          <ColorInput label="背景" value={settings.rounded?.background ?? "#000000"} onChange={(background) => updateSettings({ rounded: { ...settings.rounded!, background } })} />
        </Group>
      )}

      {active === "pdf" && (
        <Group title="合并 PDF">
          <button className="primary wide" onClick={runActiveModule} disabled={!canRun}>
            <FileArchive size={16} />
            合并 PDF
          </button>
        </Group>
      )}

      {active === "merge" && (
        <Group title="合并图片">
          <Segmented
            value={mergeOptions.layout}
            options={[
              { value: "vertical", label: "纵向" },
              { value: "horizontal", label: "横向" },
              { value: "grid", label: "宫格" }
            ]}
            onChange={(layout) => setMergeOptions((current) => ({ ...current, layout: layout as MergeImagesOptions["layout"] }))}
          />
          <NumberInput label="列" value={mergeOptions.columns ?? 3} min={1} max={12} onChange={(columns) => setMergeOptions((current) => ({ ...current, columns }))} />
          <Range label="间距" value={mergeOptions.gap} min={0} max={80} onChange={(gap) => setMergeOptions((current) => ({ ...current, gap }))} />
          <ColorInput label="背景" value={mergeOptions.background} onChange={(background) => setMergeOptions((current) => ({ ...current, background }))} />
          <button className="primary wide" onClick={runActiveModule} disabled={!canRun}>
            <Layers3 size={16} />
            合并图片
          </button>
        </Group>
      )}

      {active === "gif" && (
        <Group title="合成 GIF">
          <PresetGrid items={gifSizePresets} active={activeGifSizePreset()} onPick={applyGifSizePreset} />
          <SizeReadout width={gifOptions.width} height={gifOptions.height} />
          <Range label="间隔" value={gifOptions.delayMs} min={40} max={1000} onChange={(delayMs) => setGifOptions((current) => ({ ...current, delayMs }))} />
          <Range label="循环" value={gifOptions.loop} min={0} max={10} onChange={(loop) => setGifOptions((current) => ({ ...current, loop }))} />
          <button className="primary wide" onClick={runActiveModule} disabled={!canRun}>
            <GalleryHorizontalEnd size={16} />
            合成 GIF
          </button>
        </Group>
      )}

      {active === "manual" && (
        <Group title="手动裁剪">
          <CropReadout crop={settings.crop} />
          <button onClick={() => updateSettings({ crop: undefined })}>清除裁剪</button>
        </Group>
      )}
    </div>
  );
}
