import { AppWindow, Check, Image, Pipette, RotateCcw, Smartphone } from "lucide-react";
import {
  defaultShareSettings, shareBackgrounds, shareSizes,
  type ShareSettings, type ShareGradient, type ShareSize
} from "../shared/share-card";

interface Props {
  value: ShareSettings;
  onChange: (settings: ShareSettings) => void;
}

const frames = [
  { id: "none", title: "无边框", icon: Image },
  { id: "browser", title: "浏览器", icon: AppWindow },
  { id: "device", title: "设备", icon: Smartphone }
] as const;

const sliders = [
  { id: "padding", label: "留白", maximum: 32, suffix: "%" },
  { id: "radius", label: "圆角", maximum: 80, suffix: " px" },
  { id: "shadow", label: "阴影", maximum: 100, suffix: "%" }
] as const;

export function ShareControls({ value, onChange }: Props) {
  const update = (patch: Partial<ShareSettings>) => onChange({ ...value, ...patch });
  return (
    <section className="share-settings" aria-label="截图美化设置">
      <div className="share-heading">
        <strong>分享模板</strong>
        <button onClick={() => onChange(defaultShareSettings())} title="恢复默认美化设置">
          <RotateCcw size={12} />重置
        </button>
      </div>

      <div className="share-sizes" role="group" aria-label="画布尺寸">
        {(Object.keys(shareSizes) as ShareSize[]).map((key) => {
          const { width, height, label } = shareSizes[key];
          return (
            <button key={key} aria-pressed={value.size === key} onClick={() => update({ size: key })}>
              <i aria-hidden="true" style={{ aspectRatio: width / height }} />
              <span>{label}<small>{width} × {height}</small></span>
            </button>
          );
        })}
      </div>

      <div className="share-frames" role="group" aria-label="外框">
        {frames.map(({ id, title, icon: Icon }) => (
          <button key={id} aria-pressed={value.frame === id} onClick={() => update({ frame: id })}>
            <Icon size={14} />{title}
          </button>
        ))}
      </div>

      <div className="share-heading">
        <strong>背景</strong>
        <span>{value.background === "solid" ? value.color.toUpperCase() : shareBackgrounds[value.background].label}</span>
      </div>
      <div className="share-palette" role="group" aria-label="背景配色">
        {(Object.keys(shareBackgrounds) as ShareGradient[]).map((key) => {
          const { colors, label } = shareBackgrounds[key];
          return (
            <button
              key={key} aria-label={label} title={label} aria-pressed={value.background === key}
              onClick={() => update({ background: key })}
              style={{ background: `linear-gradient(135deg, ${colors.join(", ")})` }}
            >
              {value.background === key && <Check size={17} strokeWidth={3} />}
            </button>
          );
        })}
        <label className={`share-custom${value.background === "solid" ? " is-selected" : ""}`} title="自定义纯色" style={{ background: value.color }}>
          <Pipette size={15} />
          <input type="color" aria-label="自定义纯色" value={value.color}
            onClick={() => update({ background: "solid" })}
            onChange={(event) => update({ color: event.target.value, background: "solid" })} />
        </label>
      </div>

      {sliders.map(({ id, label, maximum, suffix }) => (
        <label className="share-slider" key={id}>
          <span>{label}</span>
          <input type="range" aria-label={label} min={0} max={maximum} value={value[id]}
            onChange={(event) => update({ [id]: Number(event.target.value) })} />
          <span>{value[id]}{suffix}</span>
        </label>
      ))}
    </section>
  );
}
