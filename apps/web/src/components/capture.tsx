import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { shrinkImage } from "../pages/team/Checklist";
import { Modal } from "./ui";

/**
 * Capture helpers for phones and tablets: signature on the screen, photos from the camera and
 * barcode scanning with a hand scanner (keyboard wedge) or the device camera.
 */

/** Signature with finger or pen; returns a PNG data URL (or null when cleared). */
export function SignaturePad({ value, onChange, label }: { value: string | null; onChange: (v: string | null) => void; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);
  useEffect(() => {
    const c = ref.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const g = c.getContext("2d")!;
    g.scale(ratio, ratio);
    g.lineWidth = 2.2;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = "#111827";
    if (value) {
      const img = new Image();
      img.onload = () => g.drawImage(img, 0, 0, c.offsetWidth, c.offsetHeight);
      img.src = value;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const down = (e: React.PointerEvent) => {
    ref.current!.setPointerCapture(e.pointerId);
    drawing.current = true;
    const g = ref.current!.getContext("2d")!;
    const [x, y] = pos(e);
    g.beginPath();
    g.moveTo(x, y);
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current) return;
    const g = ref.current!.getContext("2d")!;
    const [x, y] = pos(e);
    g.lineTo(x, y);
    g.stroke();
    dirty.current = true;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    if (dirty.current) onChange(ref.current!.toDataURL("image/png"));
  };
  const clear = () => {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    dirty.current = false;
    onChange(null);
  };
  return (
    <div className="stack" style={{ gap: "0.3rem" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span className="small muted">{label ?? t("Sign here")}</span>
        <button type="button" className="btn ghost small" onClick={clear}>{t("Clear")}</button>
      </div>
      <canvas ref={ref} className="signature-pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
    </div>
  );
}

/** Photo button with thumbnails; photos are scaled down before upload. */
export function PhotoList({ photos, onChange, max = 4 }: { photos: string[]; onChange: (p: string[]) => void; max?: number }) {
  const add = (f: File) => {
    const r = new FileReader();
    r.onload = () => void shrinkImage(String(r.result), 1024).then((img) => onChange([...photos, img].slice(0, max)));
    r.readAsDataURL(f);
  };
  return (
    <div className="row" style={{ flexWrap: "wrap" }}>
      {photos.map((p, i) => (
        <span key={i} className="photo-thumb">
          <img src={p} alt="" />
          <button type="button" aria-label={t("Remove")} onClick={() => onChange(photos.filter((_, j) => j !== i))}>✕</button>
        </span>
      ))}
      {photos.length < max && (
        <label className="btn">
          📷 {t("Add photo")}
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && add(e.target.files[0])} />
        </label>
      )}
    </div>
  );
}

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
const detectorClass = () => (window as unknown as { BarcodeDetector?: new (o?: unknown) => Detector }).BarcodeDetector;

/**
 * Scan field: a hand scanner types the code and Enter; on phones the camera button reads
 * EAN/UPC/Code 128/QR codes with the browser's barcode detector where available.
 */
export function ScanBar({ onCode, placeholder }: { onCode: (code: string) => void; placeholder?: string }) {
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const submit = () => {
    const c = code.trim();
    if (c) onCode(c);
    setCode("");
  };
  return (
    <div className="row scan-bar">
      <input
        data-scanner="1"
        inputMode="numeric"
        placeholder={placeholder ?? t("Scan or type barcode")}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        style={{ flex: 1 }}
      />
      <button type="button" className="btn" onClick={submit} disabled={!code.trim()}>↵</button>
      {detectorClass() && <button type="button" className="btn primary" onClick={() => setCamera(true)} aria-label={t("Scan with camera")}>📷</button>}
      {camera && <CameraScanner onClose={() => setCamera(false)} onCode={(c) => { setCamera(false); onCode(c); }} />}
    </div>
  );
}

function CameraScanner({ onCode, onClose }: { onCode: (c: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    const Ctor = detectorClass();
    if (!Ctor) return;
    const detector = new Ctor({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code", "itf"] });
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then(async (s) => {
        stream = s;
        const v = video.current!;
        v.srcObject = s;
        await v.play();
        const tick = async () => {
          if (stop) return;
          try {
            const found = await detector.detect(v);
            if (found[0]?.rawValue) {
              navigator.vibrate?.(60);
              onCode(found[0].rawValue);
              return;
            }
          } catch {
            /* frame not ready */
          }
          setTimeout(tick, 200);
        };
        void tick();
      })
      .catch(() => setError(t("Camera not available")));
    return () => {
      stop = true;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal title={t("Scan with camera")} onClose={onClose}>
      {error ? <p className="error">{error}</p> : <video ref={video} className="scan-video" playsInline muted />}
      <p className="small muted">{t("Hold the barcode in the frame")}</p>
    </Modal>
  );
}
