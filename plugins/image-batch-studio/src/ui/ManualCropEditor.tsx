import { useEffect, useRef, useState } from "react";
import type { CropBox, SourceFile } from "../shared/types";
import {
  containedImageRect,
  cropBoxStyle,
  cropFromDragPoints,
  pointToImageCoordinates,
  type Rect
} from "./crop-geometry";

export function ManualCropEditor({
  file,
  crop,
  onChange
}: {
  file: SourceFile;
  crop?: CropBox;
  onChange: (crop: CropBox) => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [natural, setNatural] = useState({ width: file.width ?? 1, height: file.height ?? 1 });
  const [stageGeometry, setStageGeometry] = useState<{ stageRect: Rect; imageRect: Rect } | null>(null);
  const stageGeometryRef = useRef<{ stageRect: Rect; imageRect: Rect } | null>(null);

  useEffect(() => {
    setNatural({ width: file.width ?? 1, height: file.height ?? 1 });
    stageGeometryRef.current = null;
    setStageGeometry(null);
    setDragStart(null);
  }, [file.path, file.width, file.height]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;

    const updateGeometry = () => {
      const rect = stage.getBoundingClientRect();
      const stageRect = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      };
      const geometry = { stageRect, imageRect: containedImageRect(stageRect, natural) };
      stageGeometryRef.current = geometry;
      setStageGeometry(geometry);
    };

    updateGeometry();
    const observer = new ResizeObserver(updateGeometry);
    observer.observe(stage);
    window.addEventListener("resize", updateGeometry);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateGeometry);
    };
  }, [file.path, natural.width, natural.height]);

  function measureGeometry() {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    const stageRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
    return { stageRect, imageRect: containedImageRect(stageRect, natural) };
  }

  function point(event: React.PointerEvent<HTMLDivElement>, geometry: { stageRect: Rect; imageRect: Rect }) {
    return pointToImageCoordinates({ x: event.clientX, y: event.clientY }, geometry.imageRect, natural);
  }

  function start(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const geometry = stageGeometryRef.current ?? measureGeometry();
    if (!geometry) return;
    stageGeometryRef.current = geometry;
    setStageGeometry(geometry);
    setDragStart(point(event, geometry));
  }

  function move(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragStart) return;
    const geometry = stageGeometryRef.current;
    if (!geometry) return;
    const current = point(event, geometry);
    onChange(cropFromDragPoints(dragStart, current, natural));
  }

  function end(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragStart(null);
  }

  const style = crop && stageGeometry ? cropBoxStyle(crop, stageGeometry.stageRect, stageGeometry.imageRect, natural) : undefined;

  return (
    <div ref={stageRef} className="crop-stage" onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      <img
        ref={imgRef}
        src={file.previewUrl || window.services.fileUrl(file.path)}
        alt=""
        draggable={false}
        onDragStart={(event) => event.preventDefault()}
        onLoad={(event) =>
          setNatural({
            width: event.currentTarget.naturalWidth || file.width || 1,
            height: event.currentTarget.naturalHeight || file.height || 1
          })
        }
      />
      {style && <div className="crop-box" style={style} />}
    </div>
  );
}
