import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { shareSizes, type ShareSettings } from "../shared/share-card";
import type { SourceFile } from "../shared/types";

export function SharePreview({ file, settings }: { file: SourceFile; settings: ShareSettings }) {
  const [rendered, setRendered] = useState<{ file: SourceFile; settings: ShareSettings; src: string }>();
  const [error, setError] = useState("");
  const queue = useRef(Promise.resolve());
  const { width, height } = shareSizes[settings.size];
  const current = rendered?.file === file ? rendered : undefined;
  const pending = current?.settings !== settings;

  useEffect(() => {
    let cancelled = false;
    setError("");
    // Coalesce slider events and serialize Sharp work. Superseded previews cannot replace newer ones.
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (cancelled) return;
        try {
          const src = await window.services.previewShareCard(file.path, settings);
          if (!cancelled) setRendered({ file, settings, src });
        } catch (reason) {
          if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
        }
      });
    }, 130);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [file, settings]);

  return (
    <figure className="share-preview" aria-busy={pending && !error}>
      <div className="share-stage">
        {error ? <span role="alert">{error}</span> : current && <img src={current.src} alt={`${file.name} 的美化预览`} />}
        {!error && pending && <span className="share-loading" role="status"><Loader2 className="spin" size={14} />正在生成预览</span>}
      </div>
      <figcaption><span title={file.name}>{file.name}</span><span>{width} × {height} · PNG</span></figcaption>
    </figure>
  );
}
