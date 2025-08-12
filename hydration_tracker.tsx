import React, { useEffect, useRef, useState } from "react";

/*
Hydration Tracker - Snapshot + Live + Upload (ASCII-only)

Goals:
- Track water actually drunk via simple delta logic with refill detection.
- Immediate snap mode with preview and Use/Retake.
- Keep live preview and file upload options.
- No smart quotes; safe for TS/JS parsers.

Intake logic:
- If current < last - eps  -> consumed = (last - current) * bottleMl, baseline = current
- If current > last + eps  -> refill: consumed = 0, baseline = current
- Else (within eps)        -> noise: consumed = 0, baseline = last

Default eps = 0.03 (3% of bottle height) to filter tiny errors.
*/

// ------------------------------ Pure helpers (unit-testable)
function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

function boxSmooth(arr: number[], k = 5): number[] {
  const out = new Array(arr.length).fill(0);
  for (let i = 0; i < arr.length; i++) {
    let s = 0, cnt = 0;
    for (let j = -k; j <= k; j++) {
      const idx = i + j;
      if (idx >= 0 && idx < arr.length) { s += arr[idx]; cnt++; }
    }
    out[i] = s / (cnt || 1);
  }
  return out;
}

function strongestEdgeIndex(series: number[]): number {
  let maxGrad = -Infinity, maxIdx = -1;
  for (let i = 1; i < series.length; i++) {
    const g = Math.abs(series[i] - series[i - 1]);
    if (g > maxGrad) { maxGrad = g; maxIdx = i; }
  }
  return maxIdx; // -1 if not found
}

function fillPctFromLevel(levelY: number, top: number, bottom: number): number {
  if (bottom <= top) return 0;
  const pct = 1 - (levelY - top) / (bottom - top); // top=100%, bottom=0%
  return clamp01(pct);
}

// Intake delta with refill detection
function computeIntakeDelta(
  lastPct: number | null,
  currentPct: number,
  bottleMl: number,
  eps = 0.03
): { addMl: number; newBaseline: number } {
  if (lastPct === null) return { addMl: 0, newBaseline: currentPct };
  const down = lastPct - currentPct; // positive if drank
  const up = currentPct - lastPct;   // positive if refilled

  if (down > eps) {
    const addMl = Math.round(down * bottleMl);
    return { addMl, newBaseline: currentPct };
  }
  if (up > eps) {
    // refill; do not add intake, reset baseline up
    return { addMl: 0, newBaseline: currentPct };
  }
  // within noise; keep baseline
  return { addMl: 0, newBaseline: lastPct };
}

// ------------------------------ App
export default function App() {
  // Settings
  const [goalMl, setGoalMl] = useState(2000);
  const [bottleMl, setBottleMl] = useState(600);

  // State
  const [intakeMl, setIntakeMl] = useState(0);
  const [lastFillPct, setLastFillPct] = useState<number | null>(null);
  const [currentFillPct, setCurrentFillPct] = useState<number | null>(null);
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [isFrozen, setIsFrozen] = useState(false);
  const [markMode, setMarkMode] = useState<"top" | "bottom" | null>(null);
  const [roiTop, setRoiTop] = useState<number | null>(null);
  const [roiBottom, setRoiBottom] = useState<number | null>(null);
  const [message, setMessage] = useState<string>("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamId, setSelectedCamId] = useState<string | null>(null);

  // Snap preview state
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null); // preview data URL
  const [hasPendingSnap, setHasPendingSnap] = useState(false); // shows Use/Retake

  // Dev tests
  type TestRes = { name: string; ok: boolean; note?: string };
  const [testResults, setTestResults] = useState<TestRes[] | null>(null);

  // Media
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  // Helpers
  const todayKey = () => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };

  // Load persisted state
  useEffect(() => {
    const key = `hydration:${todayKey()}`;
    const saved = localStorage.getItem(key);
    if (saved) {
      try {
        const obj = JSON.parse(saved);
        setGoalMl(obj.goalMl ?? 2000);
        setBottleMl(obj.bottleMl ?? 600);
        setIntakeMl(obj.intakeMl ?? 0);
        setLastFillPct(obj.lastFillPct ?? null);
      } catch {}
    } else {
      setIntakeMl(0);
      setLastFillPct(null);
    }
  }, []);

  // Persist on change
  useEffect(() => {
    const key = `hydration:${todayKey()}`;
    const obj = { goalMl, bottleMl, intakeMl, lastFillPct };
    localStorage.setItem(key, JSON.stringify(obj));
  }, [goalMl, bottleMl, intakeMl, lastFillPct]);

  // Enumerate cameras
  const refreshCameras = async () => {
    try {
      const devices = await navigator.mediaDevices?.enumerateDevices?.();
      const vids = (devices || []).filter((d) => d.kind === "videoinput");
      setCameras(vids);
      if (!selectedCamId && vids.length) {
        const back = vids.find((d) => /back|rear|environment/i.test(d.label));
        setSelectedCamId((back ?? vids[0]).deviceId);
      }
    } catch {}
  };

  useEffect(() => {
    refreshCameras();
    const handler = () => refreshCameras();
    navigator.mediaDevices?.addEventListener?.("devicechange", handler as any);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", handler as any);
  }, []);

  // Live camera
  const startCamera = async () => {
    setLastError(null);
    if (!window.isSecureContext) {
      setMessage("Camera needs HTTPS or localhost. Use Snap or Upload.");
      setLastError("Insecure context");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMessage("Camera API unavailable. Use Upload.");
      setLastError("getUserMedia missing");
      return;
    }
    stopCamera();
    try {
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 1280 }, height: { ideal: 720 },
      };
      if (selectedCamId) (videoConstraints as any).deviceId = { exact: selectedCamId };
      else (videoConstraints as any).facingMode = { ideal: "environment" };

      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.setAttribute("playsinline", "true");
        (videoRef.current as any).muted = true;
        await new Promise((res) => {
          if (!videoRef.current) return res(null);
          if (videoRef.current.readyState >= 1) return res(null);
          videoRef.current.onloadedmetadata = () => res(null);
        });
        await videoRef.current.play().catch(() => {});
      }
      setIsCameraOn(true);
      setIsFrozen(false);
      setMessage("Camera on. Streaming...");
      drawLoop();
    } catch (e: any) {
      setLastError(`${e?.name || "Error"}: ${e?.message || ""}`);
      setMessage("Could not access live camera. Try Snap or Upload.");
    }
  };

  const stopCamera = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) (videoRef.current as any).srcObject = null;
    setIsCameraOn(false);
  };

  // Immediate Snap with preview and Use/Retake
  const snapPhoto = async () => {
    setLastError(null);
    setMessage("Snapping...");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setMessage("Snap needs HTTPS or localhost. Use Upload.");
      setLastError("No secure context or getUserMedia");
      return;
    }
    stopCamera();
    try {
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 1280 }, height: { ideal: 720 },
      };
      if (selectedCamId) (videoConstraints as any).deviceId = { exact: selectedCamId };
      else (videoConstraints as any).facingMode = { ideal: "environment" };

      const stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      const v = document.createElement("video");
      v.setAttribute("playsinline", "true");
      (v as any).muted = true;
      v.srcObject = stream;
      await new Promise<void>((res) => { v.onloadedmetadata = () => res(); });
      await v.play().catch(() => {});

      const w = v.videoWidth || 1280;
      const h = v.videoHeight || 720;
      const tmp = document.createElement("canvas");
      tmp.width = w; tmp.height = h;
      tmp.getContext("2d")!.drawImage(v, 0, 0, w, h);
      const dataUrl = tmp.toDataURL("image/jpeg", 0.92);

      // stop stream immediately
      stream.getTracks().forEach(t => t.stop());

      // show preview and wait for Use/Retake
      setSnapshotUrl(dataUrl);
      setHasPendingSnap(true);
      setMessage("Preview ready. Use or Retake.");
    } catch (e: any) {
      setLastError(`${e?.name || "Error"}: ${e?.message || ""}`);
      setMessage("Could not snap photo. Use Upload.");
    }
  };

  // Use the snapped preview as the working image on the main canvas
  const useSnapshot = () => {
    if (!snapshotUrl) return;
    const img = new Image();
    img.onload = () => {
      const c = canvasRef.current;
      const o = overlayRef.current;
      if (!c || !o) return;
      const ctx = c.getContext("2d");
      const octx = o.getContext("2d");
      if (!ctx || !octx) return;
      c.width = img.width; c.height = img.height;
      o.width = img.width; o.height = img.height;
      ctx.drawImage(img, 0, 0, img.width, img.height);
      octx.clearRect(0, 0, o.width, o.height);
      setIsFrozen(true);
      setIsCameraOn(false);
      setSnapshotUrl(null);
      setHasPendingSnap(false);
      setMessage("Photo set. Mark TOP and BOTTOM, then Scan.");
    };
    img.src = snapshotUrl;
  };

  const retakeSnapshot = () => {
    setSnapshotUrl(null);
    setHasPendingSnap(false);
    setMessage("Retake ready.");
  };

  // Draw loop for live preview
  const drawLoop = () => {
    const v = videoRef.current;
    const c = canvasRef.current;
    const o = overlayRef.current;
    if (!v || !c || !o) return;

    const ctx = c.getContext("2d");
    const octx = o.getContext("2d");
    if (!ctx || !octx) return;

    const w = v.videoWidth || 1280;
    const h = v.videoHeight || 720;
    c.width = w; c.height = h;
    o.width = w; o.height = h;

    const render = () => {
      if (!isFrozen && isCameraOn) {
        ctx.drawImage(v, 0, 0, w, h);
        octx.clearRect(0, 0, w, h);
        octx.strokeStyle = "#10b981"; octx.lineWidth = 2;
        if (roiTop !== null) { octx.beginPath(); octx.moveTo(0, roiTop); octx.lineTo(w, roiTop); octx.stroke(); }
        if (roiBottom !== null) { octx.beginPath(); octx.moveTo(0, roiBottom); octx.lineTo(w, roiBottom); octx.stroke(); }
      }
      rafRef.current = requestAnimationFrame(render);
    };
    render();
  };

  const freezeFrame = () => {
    if (!isCameraOn) return;
    setIsFrozen(true);
    setMessage("Frame frozen. Mark bottle TOP then BOTTOM, then Scan.");
  };

  const unfreeze = () => {
    setIsFrozen(false);
    setMessage("Live view resumed.");
  };

  // Overlay clicks to set ROI top/bottom
  useEffect(() => {
    const o = overlayRef.current;
    if (!o) return;

    const handle = (e: MouseEvent) => {
      if (!isFrozen) return;
      const rect = o.getBoundingClientRect();
      const y = ((e.clientY - rect.top) / rect.height) * o.height;
      if (markMode === "top") {
        setRoiTop(Math.max(0, Math.min(o.height, y)));
        setMarkMode("bottom");
        setMessage("Top set. Now click to set BOTTOM line.");
      } else if (markMode === "bottom") {
        setRoiBottom(Math.max(0, Math.min(o.height, y)));
        setMarkMode(null);
        setMessage("Bottom set. Click Scan Fill.");
      }
    };

    o.addEventListener("click", handle);
    return () => o.removeEventListener("click", handle);
  }, [markMode, isFrozen]);

  const beginMarking = () => {
    if (!isFrozen) {
      setMessage("Freeze, snap, or upload a photo first.");
      return;
    }
    setRoiTop(null);
    setRoiBottom(null);
    setMarkMode("top");
    setMessage("Click the bottle's TOP boundary.");
  };

  // Upload a still photo (file picker)
  const handleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const c = canvasRef.current;
      const o = overlayRef.current;
      if (!c || !o) return;
      const ctx = c.getContext("2d");
      const octx = o.getContext("2d");
      if (!ctx || !octx) return;
      c.width = img.width; c.height = img.height;
      o.width = img.width; o.height = img.height;
      ctx.drawImage(img, 0, 0, img.width, img.height);
      octx.clearRect(0, 0, o.width, o.height);
      setIsFrozen(true);
      setIsCameraOn(false);
      setMessage("Photo loaded. Mark TOP and BOTTOM, then Scan.");
    };
    img.src = URL.createObjectURL(file);
  };

  // Compute fill percentage inside ROI
  const scanFill = () => {
    const c = canvasRef.current;
    if (!c || roiTop === null || roiBottom === null) {
      setMessage("Mark TOP and BOTTOM first.");
      return;
    }
    const top = Math.min(roiTop, roiBottom);
    const bottom = Math.max(roiTop, roiBottom);
    const h = bottom - top;
    if (h < 20) {
      setMessage("ROI too small. Re-mark a taller region.");
      return;
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;

    const { width: w } = c;
    const x1 = Math.floor(w * 0.35);
    const x2 = Math.floor(w * 0.65);

    const rows = Math.floor(h);
    const brightness: number[] = new Array(rows).fill(0);

    for (let i = 0; i < rows; i++) {
      const y = Math.floor(top + i);
      const img = ctx.getImageData(x1, y, x2 - x1, 1);
      const data = img.data;
      let sum = 0;
      for (let p = 0; p < data.length; p += 4) {
        const r = data[p], g = data[p + 1], b = data[p + 2];
        sum += 0.299 * r + 0.587 * g + 0.114 * b;
      }
      brightness[i] = sum / (x2 - x1);
    }

    const smoothed = boxSmooth(brightness, 5);
    const idx = strongestEdgeIndex(smoothed);
    if (idx === -1) { setMessage("Could not find liquid level. Try better lighting/background."); return; }

    const levelY = top + idx;
    const o = overlayRef.current;
    if (o) {
      const octx = o.getContext("2d");
      if (octx) {
        octx.strokeStyle = "#ef4444"; octx.lineWidth = 2;
        octx.beginPath(); octx.moveTo(0, levelY); octx.lineTo(o.width, levelY); octx.stroke();
      }
    }

    const clamped = fillPctFromLevel(levelY, top, bottom);
    setCurrentFillPct(clamped);
    setMessage(`Scan done. Estimated fill: ${(clamped * 100).toFixed(1)}%`);
  };

  // Apply intake logic based on current scan
  const addFromScanDelta = () => {
    if (currentFillPct === null) { setMessage("Scan first."); return; }
    const { addMl, newBaseline } = computeIntakeDelta(lastFillPct, currentFillPct, bottleMl, 0.03);
    if (addMl > 0) {
      setIntakeMl((v) => v + addMl);
      setMessage(`Added ${addMl} ml from scan.`);
    } else {
      if (lastFillPct !== null) {
        if (currentFillPct > lastFillPct + 0.03) {
          setMessage("Refill detected. Baseline updated.");
        } else {
          setMessage("No significant change. Baseline kept.");
        }
      } else {
        setMessage("Baseline set. Scan again after a sip.");
      }
    }
    setLastFillPct(newBaseline);
  };

  const resetDay = () => {
    setIntakeMl(0);
    setLastFillPct(null);
    setCurrentFillPct(null);
    setMessage("New day reset.");
  };

  // ------------------------------ Dev self-tests
  useEffect(() => {
    const tests: TestRes[] = [];

    // existing tests
    (function () {
      const arr = [1, 1, 1, 1, 10, 10, 10];
      const idx = strongestEdgeIndex(arr);
      tests.push({ name: "edge index on step", ok: idx === 4, note: `idx=${idx}` });
    })();

    (function () {
      const arr = [0, 10, 0, 10, 0, 10];
      const sm = boxSmooth(arr, 2);
      const ok = sm.length === arr.length && sm.every((v) => Number.isFinite(v));
      tests.push({ name: "boxSmooth basic", ok });
    })();

    (function () {
      const pct = fillPctFromLevel(25, 0, 100);
      tests.push({ name: "fillPct mid", ok: Math.abs(pct - 0.75) < 1e-6, note: `pct=${pct}` });
    })();

    (function () {
      const p1 = fillPctFromLevel(-10, 0, 100);
      const p2 = fillPctFromLevel(110, 0, 100);
      tests.push({ name: "fillPct clamp", ok: p1 === 1 && p2 === 0, note: `${p1},${p2}` });
    })();

    (function () {
      const rows = 60, top = 100, bottom = 160, edgeAt = 30;
      const bright: number[] = [];
      for (let i = 0; i < rows; i++) bright.push(i < edgeAt ? 200 : 50);
      const sm = boxSmooth(bright, 3);
      const idx = strongestEdgeIndex(sm);
      const levelY = top + idx;
      const pct = fillPctFromLevel(levelY, top, bottom);
      const ok = Math.abs(idx - edgeAt) <= 2 && pct > 0.45 && pct < 0.55;
      tests.push({ name: "synthetic profile", ok, note: `idx=${idx}, pct=${pct.toFixed(2)}` });
    })();

    // new tests for intake logic
    (function () {
      const r1 = computeIntakeDelta(null, 0.80, 600);
      const r2 = computeIntakeDelta(r1.newBaseline, 0.50, 600);
      tests.push({ name: "intake delta basic", ok: r2.addMl === Math.round(0.30 * 600), note: `addMl=${r2.addMl}` });
    })();

    (function () {
      // refill should add 0 and raise baseline
      const r1 = computeIntakeDelta(0.50, 0.80, 600);
      tests.push({ name: "refill baseline reset", ok: r1.addMl === 0 && Math.abs(r1.newBaseline - 0.80) < 1e-9 });
    })();

    (function () {
      // noise within eps should add 0 and keep baseline
      const r = computeIntakeDelta(0.50, 0.485, 600, 0.03);
      tests.push({ name: "noise threshold keep baseline", ok: r.addMl === 0 && Math.abs(r.newBaseline - 0.50) < 1e-9 });
    })();

    setTestResults(tests);
  }, []);

  // ------------------------------ UI
  const progress = Math.min(1, intakeMl / goalMl);
  const emptyPct = currentFillPct !== null ? (1 - currentFillPct) : null;

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 flex flex-col items-center p-4 gap-4">
      <div className="w-full max-w-4xl">
        <header className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-bold">Hydration Tracker</h1>
          <div className="text-sm text-neutral-500">{todayKey()}</div>
        </header>

        {/* Progress */}
        <section className="mt-4 p-4 bg-white rounded-2xl shadow-sm grid gap-3">
          <div className="flex items-center justify-between">
            <div className="text-lg font-semibold">Daily goal</div>
            <div className="text-sm">{intakeMl} / {goalMl} ml</div>
          </div>
          <div className="w-full h-4 bg-neutral-200 rounded-full overflow-hidden">
            <div
              className="h-4 rounded-full transition-all"
              style={{ width: `${progress * 100}%`, background: "linear-gradient(90deg, #34d399, #3b82f6)" }}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex items-center gap-2 text-sm">
              <span>Goal (ml)</span>
              <input
                type="number"
                className="border rounded-lg px-2 py-1 w-28"
                value={goalMl}
                onChange={(e) => setGoalMl(Math.max(0, Number(e.target.value)))}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span>Bottle (ml)</span>
              <input
                type="number"
                className="border rounded-lg px-2 py-1 w-28"
                value={bottleMl}
                onChange={(e) => setBottleMl(Math.max(1, Number(e.target.value)))}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button onClick={() => setIntakeMl((v) => Math.max(0, v - 250))} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">-250 ml</button>
            <button onClick={() => setIntakeMl((v) => v + 250)} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">+250 ml</button>
            <button onClick={resetDay} className="ml-auto px-3 py-2 bg-white border rounded-xl text-sm hover:bg-neutral-50">Reset day</button>
          </div>
        </section>

        {/* Camera / Photo */}
        <section className="mt-4 p-4 bg-white rounded-2xl shadow-sm grid gap-3">
          <div className="flex items-center justify-between">
            <div className="text-lg font-semibold">Bottle scanner</div>
            {currentFillPct !== null && (
              <div className="text-sm text-neutral-600">Est. fill {(currentFillPct * 100).toFixed(1)}% · Empty {(emptyPct! * 100).toFixed(1)}%</div>
            )}
          </div>

          <div className="relative w-full overflow-hidden rounded-2xl bg-black">
            <video ref={videoRef} className="w-full h-auto block" playsInline muted />
            <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" style={{ imageRendering: "auto" }} />
            <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-auto" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button onClick={refreshCameras} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Refresh cams</button>
            {cameras.length > 0 && (
              <select
                className="px-2 py-2 border rounded-xl text-sm"
                value={selectedCamId ?? ""}
                onChange={(e) => setSelectedCamId(e.target.value)}
                title="Select camera"
              >
                {cameras.map((c) => (
                  <option key={c.deviceId} value={c.deviceId}>{c.label || `Camera ${c.deviceId.slice(0, 6)}`}</option>
                ))}
              </select>
            )}
            <button onClick={snapPhoto} className="px-3 py-2 bg-indigo-600 text-white rounded-xl text-sm hover:opacity-90">Snap photo (one-shot)</button>
            {!isCameraOn ? (
              <button onClick={startCamera} className="px-3 py-2 bg-emerald-600 text-white rounded-xl text-sm hover:opacity-90">Start live camera</button>
            ) : (
              <button onClick={stopCamera} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Stop live</button>
            )}
            <button onClick={freezeFrame} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Freeze</button>
            <button onClick={unfreeze} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Unfreeze</button>
            <button onClick={beginMarking} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Mark top/bottom</button>
            <button onClick={scanFill} className="px-3 py-2 bg-blue-600 text-white rounded-xl text-sm hover:opacity-90">Scan fill</button>
            <button onClick={addFromScanDelta} className="px-3 py-2 bg-emerald-600 text-white rounded-xl text-sm hover:opacity-90">Add from scan</button>
            <label className="ml-auto px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200 cursor-pointer">
              <input type="file" accept="image/*" onChange={handleUpload} className="hidden" />
              Upload photo
            </label>
          </div>

          {hasPendingSnap && snapshotUrl && (
            <div className="mt-3 p-3 border rounded-xl bg-neutral-50">
              <div className="text-sm mb-2">Preview</div>
              <img src={snapshotUrl} alt="snapshot preview" className="w-full h-auto rounded-lg" />
              <div className="mt-2 flex gap-2">
                <button onClick={useSnapshot} className="px-3 py-2 bg-blue-600 text-white rounded-xl text-sm hover:opacity-90">Use photo</button>
                <button onClick={retakeSnapshot} className="px-3 py-2 bg-neutral-100 rounded-xl text-sm hover:bg-neutral-200">Retake</button>
              </div>
            </div>
          )}

          <div className="text-sm text-neutral-600">
            Snap for a quick still with Use/Retake, or Start live camera if allowed. If blocked, Upload a file.
            After you have a still, click Mark top/bottom, then Scan, drink, snap/scan again, and Add from scan.
          </div>

          {message && <div className="text-sm text-blue-600">{message}</div>}
          {lastError && <div className="text-sm text-red-600">{lastError}</div>}
        </section>

        {/* Quick stats */}
        <section className="mt-4 p-4 bg-white rounded-2xl shadow-sm grid gap-3">
          <div className="text-lg font-semibold">Quick stats</div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
            <Stat label="Progress" value={`${Math.round(progress * 100)}%`} />
            <Stat label="Goal" value={`${goalMl} ml`} />
            <Stat label="Intake" value={`${intakeMl} ml`} />
            <Stat label="Bottle" value={`${bottleMl} ml`} />
          </div>
        </section>

        {/* Dev tests */}
        {testResults && (
          <section className="mt-4 p-4 bg-white rounded-2xl shadow-sm">
            <div className="text-lg font-semibold mb-2">Dev tests</div>
            <ul className="text-sm list-disc pl-5">
              {testResults.map((t, i) => (
                <li key={i} className={t.ok ? "text-emerald-600" : "text-red-600"}>
                  {t.ok ? "PASS" : "FAIL"} — {t.name}{t.note ? ` (${t.note})` : ""}
                </li>
              ))}
            </ul>
          </section>
        )}

        <footer className="py-6 text-center text-xs text-neutral-500">
          MVP build for camera-based hydration tracking. Accuracy depends on lighting and bottle clarity.
        </footer>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="p-3 bg-neutral-50 border rounded-2xl">
      <div className="text-neutral-500">{label}</div>
      <div className="text-base font-semibold">{value}</div>
    </div>
  );
}
