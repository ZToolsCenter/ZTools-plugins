import type { CropBox, WatermarkPosition } from "../shared/types";

const positions: Array<{ value: WatermarkPosition; label: string }> = [
  { value: "northwest", label: "左上" },
  { value: "north", label: "上" },
  { value: "northeast", label: "右上" },
  { value: "west", label: "左" },
  { value: "center", label: "中" },
  { value: "east", label: "右" },
  { value: "southwest", label: "左下" },
  { value: "south", label: "下" },
  { value: "southeast", label: "右下" }
];

export function PresetGrid({
  items,
  active,
  onPick
}: {
  items: Array<{ value: string; label: string; description?: string }>;
  active: string;
  onPick: (value: string) => void;
}) {
  return (
    <div className="preset-grid">
      {items.map((item) => (
        <button key={item.value} className={item.value === active ? "active" : ""} onClick={() => onPick(item.value)}>
          <span>{item.label}</span>
          {item.description && <small>{item.description}</small>}
        </button>
      ))}
    </div>
  );
}

export function PositionGrid({ value, onChange }: { value: WatermarkPosition; onChange: (position: WatermarkPosition) => void }) {
  return (
    <div className="position-grid" aria-label="水印位置">
      {positions.map((position) => (
        <button
          key={position.value}
          className={position.value === value ? "active" : ""}
          onClick={() => onChange(position.value)}
          title={position.label}
        >
          <span>{position.label}</span>
        </button>
      ))}
    </div>
  );
}

export function CropReadout({ crop }: { crop?: CropBox }) {
  return (
    <div className="readout-grid">
      <span>左 {crop?.left ?? 0}</span>
      <span>上 {crop?.top ?? 0}</span>
      <span>宽 {crop?.width ?? 0}</span>
      <span>高 {crop?.height ?? 0}</span>
    </div>
  );
}

export function SizeReadout({ width, height }: { width: number; height: number }) {
  return (
    <div className="readout-grid">
      <span>宽 {width}</span>
      <span>高 {height}</span>
    </div>
  );
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="control-group">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

export function TextInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function NumberInput({
  label,
  value,
  min,
  max,
  onChange
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

export function Range({
  label,
  value,
  min,
  max,
  onChange
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input type="range" value={value} min={min} max={max} onChange={(event) => onChange(Number(event.target.value))} />
      <b>{value}</b>
    </label>
  );
}

export function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field color-field">
      <span>{label}</span>
      <input type="color" value={value.startsWith("#") ? value : "#ffffff"} onChange={(event) => onChange(event.target.value)} />
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="toggle">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function Select({
  label,
  value,
  options,
  onChange
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Segmented({
  value,
  options,
  onChange
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="segmented">
      {options.map((option) => (
        <button key={option.value} className={option.value === value ? "active" : ""} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
