"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import UPNG from "upng-js";
import { saveImageElement } from "./shared-assets";

type Adjustment = "Blur" | "Exposure" | "Saturation" | "Contrast" | "Hue" | "Low Res";
type Stroke = { x: number; y: number; r: number; mode: "add" | "subtract" };
type Layer = {
  id: number;
  name: string;
  type: Adjustment;
  value: number;
  enabled: boolean;
  low: number;
  high: number;
  feather: number;
  opacity: number;
  expand: number;
  smooth: number;
  strokes: Stroke[];
  tapePreset: "off" | "cleanVhs" | "wornVhs" | "vhsc" | "video8" | "security" | "broken";
};
type Fit = "stretch" | "crop";
type DepthCanvas = HTMLCanvasElement | OffscreenCanvas;
type DepthResult = { depth: { toCanvas: () => Promise<DepthCanvas> } };
type DepthEstimator = (source: string) => Promise<DepthResult | DepthResult[]>;
type AiDepthControls = {
  near:number; far:number; gamma:number; relief:number; reliefMidpoint:number;
  smoothing:number; form:number; fine:number; edge:number; detailTransfer:number;
  detailScale:number; detailThreshold:number; protectEdges:number;
};
const aiDepthDefaults:AiDepthControls={near:8,far:94,gamma:.9,relief:100,reliefMidpoint:50,smoothing:1,form:0,fine:0,edge:20,detailTransfer:0,detailScale:5,detailThreshold:3,protectEdges:75};
const aiDepthGroups=[
  {label:"Depth range",items:[["near","Near clip",0,49,1,"%"],["far","Far clip",51,100,1,"%"]]},
  {label:"Depth shaping",items:[["gamma","Gamma",.25,2.5,.05,""],["relief","Depth relief",0,300,1,"%"],["reliefMidpoint","Relief midpoint",0,100,1,"%"]]},
  {label:"AI-map detail",items:[["smoothing","Smoothing",0,12,.5," px"],["form","Form detail",0,200,1,"%"],["fine","Fine detail",0,200,1,"%"],["edge","Edge detail",0,200,1,"%"]]},
  {label:"Original detail transfer",items:[["detailTransfer","Detail transfer",-200,200,1,"%"],["detailScale","Detail scale",1,30,1," px"],["detailThreshold","Detail threshold",0,20,.5,"%"],["protectEdges","Protect edges",0,100,1,"%"]]},
] as const;
const cfg: Record<
  Adjustment,
  { min: number; max: number; step: number; initial: number; unit: string }
> = {
  Blur: { min: 0, max: 30, step: 1, initial: 8, unit: "px" },
  Exposure: { min: -2, max: 2, step: 0.1, initial: 0.4, unit: " EV" },
  Saturation: { min: -100, max: 100, step: 1, initial: 20, unit: "%" },
  Contrast: { min: -100, max: 100, step: 1, initial: 15, unit: "%" },
  Hue: { min: -180, max: 180, step: 1, initial: 20, unit: "°" },
  "Low Res": { min: 0, max: 91, step: 1, initial: 86, unit: "" },
};
const makeLayer = (type: Adjustment, copy?: Partial<Layer>): Layer => ({
  name: type,
  type,
  value: cfg[type].initial,
  enabled: true,
  low: 58,
  high: 100,
  feather: 12,
  opacity: 100,
  expand: 0,
  smooth: 0,
  strokes: [],
  tapePreset: "off",
  ...copy,
  id: copy?.id ?? Date.now() + Math.random(),
});
const lowResPixels=(value:number)=>value<=50?1+value*.02:value<=70?2+(value-50)*.05:value<=80?3+(value-70)*.1:value<=86?4+(value-80):10+(value-86)*2;
const rasterHash=(x:number,y:number,seed:number)=>{let n=(Math.imul(x|0,374761393)+Math.imul(y|0,668265263)+(seed>>>0))>>>0;n=Math.imul(n^(n>>>13),1274126177)>>>0;return(n^(n>>>16))>>>0};
const byte=(value:number)=>Math.max(0,Math.min(255,value));
function pixelAdjustment(base:ImageData,type:Exclude<Adjustment,"Low Res">,value:number,outScale:number){
  const {width:w,height:h,data:input}=base;
  if(type==="Blur"){
    const radius=Math.max(0,Math.round(value*outScale));
    if(!radius)return new ImageData(new Uint8ClampedArray(input),w,h);
    const span=radius*2+1,temp=new Float32Array(input.length),output=new Uint8ClampedArray(input.length);
    for(let y=0;y<h;y++)for(let channel=0;channel<3;channel++){
      let sum=0;
      for(let n=-radius;n<=radius;n++)sum+=input[(y*w+Math.max(0,Math.min(w-1,n)))*4+channel];
      for(let x=0;x<w;x++){
        const i=(y*w+x)*4;temp[i+channel]=sum/span;
        const remove=Math.max(0,Math.min(w-1,x-radius)),add=Math.max(0,Math.min(w-1,x+radius+1));
        sum+=input[(y*w+add)*4+channel]-input[(y*w+remove)*4+channel];
      }
    }
    for(let x=0;x<w;x++)for(let channel=0;channel<3;channel++){
      let sum=0;
      for(let n=-radius;n<=radius;n++)sum+=temp[(Math.max(0,Math.min(h-1,n))*w+x)*4+channel];
      for(let y=0;y<h;y++){
        const i=(y*w+x)*4;output[i+channel]=sum/span;output[i+3]=input[i+3];
        const remove=Math.max(0,Math.min(h-1,y-radius)),add=Math.max(0,Math.min(h-1,y+radius+1));
        sum+=temp[(add*w+x)*4+channel]-temp[(remove*w+x)*4+channel];
      }
    }
    return new ImageData(output,w,h);
  }
  const output=new Uint8ClampedArray(input),exposure=Math.pow(2,value),amount=1+value/100,angle=value*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  for(let i=0;i<input.length;i+=4){
    const r=input[i],g=input[i+1],b=input[i+2];
    if(type==="Exposure"){output[i]=byte(r*exposure);output[i+1]=byte(g*exposure);output[i+2]=byte(b*exposure)}
    else if(type==="Saturation"){const l=.2126*r+.7152*g+.0722*b;output[i]=byte(l+(r-l)*amount);output[i+1]=byte(l+(g-l)*amount);output[i+2]=byte(l+(b-l)*amount)}
    else if(type==="Contrast"){output[i]=byte((r-128)*amount+128);output[i+1]=byte((g-128)*amount+128);output[i+2]=byte((b-128)*amount+128)}
    else {output[i]=byte((.213+.787*cos-.213*sin)*r+(.715-.715*cos-.715*sin)*g+(.072-.072*cos+.928*sin)*b);output[i+1]=byte((.213-.213*cos+.143*sin)*r+(.715+.285*cos+.14*sin)*g+(.072-.072*cos-.283*sin)*b);output[i+2]=byte((.213-.213*cos-.787*sin)*r+(.715-.715*cos+.715*sin)*g+(.072+.928*cos+.072*sin)*b)}
  }
  return new ImageData(output,w,h);
}
const tapePresets={off:[0,0,0,0,1,false] as const,cleanVhs:[12,10,18,3,1,false] as const,wornVhs:[58,42,55,40,3,false] as const,vhsc:[32,20,38,18,2,true] as const,video8:[22,14,24,10,1,true] as const,security:[46,32,18,30,4,true] as const,broken:[82,94,70,78,4,false] as const};
function demo(kind: "photo" | "depth") {
  const x = document.createElement("canvas");
  x.width = 1200;
  x.height = 800;
  const c = x.getContext("2d")!;
  if (kind === "depth") {
    const g = c.createLinearGradient(0, 800, 0, 0);
    g.addColorStop(0, "#242424");
    g.addColorStop(0.55, "#aaa");
    g.addColorStop(1, "#f5f5f5");
    c.fillStyle = g;
    c.fillRect(0, 0, 1200, 800);
    c.fillStyle = "#171717";
    c.beginPath();
    c.ellipse(580, 620, 190, 225, 0, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.arc(580, 335, 106, 0, Math.PI * 2);
    c.fill();
  } else {
    const g = c.createLinearGradient(0, 0, 0, 800);
    g.addColorStop(0, "#c9bda9");
    g.addColorStop(0.52, "#746f69");
    g.addColorStop(1, "#22211f");
    c.fillStyle = g;
    c.fillRect(0, 0, 1200, 800);
    c.fillStyle = "#605a4e";
    c.beginPath();
    c.moveTo(0, 430);
    c.lineTo(210, 210);
    c.lineTo(390, 430);
    c.lineTo(575, 170);
    c.lineTo(790, 430);
    c.lineTo(1010, 230);
    c.lineTo(1200, 410);
    c.lineTo(1200, 620);
    c.lineTo(0, 620);
    c.fill();
    c.fillStyle = "#1e1f1c";
    c.fillRect(0, 600, 1200, 200);
    c.fillStyle = "#ba6239";
    c.beginPath();
    c.ellipse(580, 645, 178, 205, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#d4a382";
    c.beginPath();
    c.arc(580, 365, 77, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#25201d";
    c.beginPath();
    c.arc(580, 322, 82, Math.PI, 0);
    c.fill();
  }
  const i = new Image();
  i.src = x.toDataURL();
  return i;
}
function drawFit(
  c: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  fit: Fit,
) {
  if (fit === "stretch") {
    c.drawImage(img, 0, 0, w, h);
    return;
  }
  const s = Math.max(w / img.width, h / img.height),
    sw = w / s,
    sh = h / s;
  c.drawImage(
    img,
    (img.width - sw) / 2,
    (img.height - sh) / 2,
    sw,
    sh,
    0,
    0,
    w,
    h,
  );
}
function fitDepth(
  src: Float32Array,
  sw: number,
  sh: number,
  w: number,
  h: number,
  fit: Fit,
) {
  const out = new Float32Array(w * h),
    scale = fit === "crop" ? Math.max(w / sw, h / sh) : 0,
    cw = fit === "crop" ? w / scale : sw,
    ch = fit === "crop" ? h / scale : sh,
    ox = (sw - cw) / 2,
    oy = (sh - ch) / 2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx =
          fit === "crop" ? ox + ((x + 0.5) * cw) / w : ((x + 0.5) * sw) / w,
        sy = fit === "crop" ? oy + ((y + 0.5) * ch) / h : ((y + 0.5) * sh) / h,
        x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx))),
        y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy))),
        x1 = Math.min(sw - 1, x0 + 1),
        y1 = Math.min(sh - 1, y0 + 1),
        tx = sx - x0,
        ty = sy - y0;
      out[y * w + x] =
        (src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx) * (1 - ty) +
        (src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx) * ty;
    }
  return out;
}

export default function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null),
    depthData = useRef<Float32Array | null>(null),
    depthHi = useRef<{
      data: Float32Array;
      width: number;
      height: number;
    } | null>(null);
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null),
    [depth, setDepth] = useState<HTMLImageElement | null>(null),
    [ready, setReady] = useState(false),
    [depthPrecision, setDepthPrecision] = useState("Not loaded");
  const [layers, setLayersRaw] = useState<Layer[]>([
      makeLayer("Blur", { id: 1 }),
    ]),
    [active, setActive] = useState(1);
  const [history, setHistory] = useState<Layer[][]>([]),
    [future, setFuture] = useState<Layer[][]>([]);
  const [invert, setInvert] = useState(false),
    [fit, setFit] = useState<Fit>("stretch"),
    [view, setView] = useState<"result" | "depth" | "mask">("result"),
    [overlay, setOverlay] = useState(true),
    [brush, setBrush] = useState<"off" | "add" | "subtract">("off"),
    [brushSize, setBrushSize] = useState(8),
    [hist, setHist] = useState<number[]>(Array(32).fill(0)),
    [exportOpen, setExportOpen] = useState(false),
    [format, setFormat] = useState("png"),
    [quality, setQuality] = useState(92),
    [scale, setScale] = useState(100),
    [notice, setNotice] = useState("Upload an image and depth map to begin"),
    [dragId, setDragId] = useState<number | null>(null);
  const estimator = useRef<DepthEstimator | null>(null);
  const rawAiDepth = useRef<HTMLCanvasElement | null>(null);
  const [generatingDepth, setGeneratingDepth] = useState(false),
    [generationProgress, setGenerationProgress] = useState(""),
    [aiDepthControls,setAiDepthControls]=useState(aiDepthDefaults);
  const current = layers.find((l) => l.id === active) || layers[0];
  const mismatch = !!(
    photo &&
    depth &&
    (photo.width !== depth.width || photo.height !== depth.height)
  );
  const commit = useCallback((fn: (l: Layer[]) => Layer[]) => {
    setLayersRaw((prev) => {
      setHistory((h) => [...h.slice(-39), prev]);
      setFuture([]);
      return fn(prev);
    });
  }, []);
  const patchCurrent = (p: Partial<Layer>) =>
    commit((ls) => ls.map((l) => (l.id === active ? { ...l, ...p } : l)));
  useEffect(() => {
    try {
      const s = localStorage.getItem("depthlab-session");
      if (s) {
        const parsed = JSON.parse(s);
        if (parsed.layers?.length) {
          setLayersRaw(parsed.layers);
          setActive(parsed.active || parsed.layers[0].id);
          setInvert(!!parsed.invert);
          setFit(parsed.fit || "stretch");
          setNotice("Settings restored · upload source files to continue");
        }
      }
    } catch {}
  }, []);
  useEffect(() => {
    if (!depth || !photo) return;
    const w = photo.width,
      h = photo.height;
    let values: Float32Array;
    if (depthHi.current)
      values = fitDepth(
        depthHi.current.data,
        depthHi.current.width,
        depthHi.current.height,
        w,
        h,
        fit,
      );
    else {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const x = c.getContext("2d")!;
      drawFit(x, depth, w, h, fit);
      const d = x.getImageData(0, 0, w, h).data;
      values = new Float32Array(w * h);
      for (let i = 0; i < values.length; i++) values[i] = d[i * 4] / 255;
    }
    depthData.current = values;
    const bins = Array(32).fill(0);
    for (let i = 0; i < values.length; i += 16)
      bins[Math.min(31, Math.floor(values[i] * 32))]++;
    const m = Math.max(...bins);
    setHist(bins.map((v) => v / m));
  }, [depth, photo, fit, depthPrecision]);
  const makeMask = useCallback(
    (l: Layer, w: number, h: number, rgba: Uint8ClampedArray) => {
      let dd: Float32Array;
      if (depthHi.current)
        dd = fitDepth(
          depthHi.current.data,
          depthHi.current.width,
          depthHi.current.height,
          w,
          h,
          fit,
        );
      else if (depthData.current?.length === w * h) dd = depthData.current;
      else {
        dd = new Float32Array(w * h);
        for (let i = 0; i < dd.length; i++) dd[i] = rgba[i * 4] / 255;
      }
      const mask = new Uint8ClampedArray(w * h),
        a = (l.low - l.expand) / 100,
        b = (l.high + l.expand) / 100,
        f = (l.feather + l.smooth) / 100;
      for (let i = 0; i < mask.length; i++) {
        let z = dd[i];
        if (invert) z = 1 - z;
        let m = z >= a && z <= b ? 1 : 0;
        if (f > 0) {
          if (z < a) m = Math.max(0, 1 - (a - z) / f);
          else if (z > b) m = Math.max(0, 1 - (z - b) / f);
          else m = Math.min(1, (z - a) / f, (b - z) / f);
        }
        mask[i] = m * 255;
      }
      for (const s of l.strokes) {
        const cx = s.x * w,
          cy = s.y * h,
          r = (s.r / 100) * Math.min(w, h);
        for (let y = Math.max(0, (cy - r) | 0); y < Math.min(h, cy + r); y++)
          for (
            let x = Math.max(0, (cx - r) | 0);
            x < Math.min(w, cx + r);
            x++
          ) {
            const q = y * w + x,
              d = Math.hypot(x - cx, y - cy);
            if (d < r) {
              const v = (1 - d / r) * 255;
              mask[q] =
                s.mode === "add"
                  ? Math.max(mask[q], v)
                  : Math.min(mask[q], 255 - v);
            }
          }
      }
      return mask;
    },
    [invert, fit],
  );
  const render = useCallback(
    (exporting = false, outScale = 1) => {
      const canvas = canvasRef.current;
      if (!canvas || !photo || !depth) return;
      const w = Math.max(1, Math.round(photo.width * outScale)),
        h = Math.max(1, Math.round(photo.height * outScale));
      canvas.width = w;
      canvas.height = h;
      const c = canvas.getContext("2d", { willReadFrequently: true })!;
      const dc = document.createElement("canvas");
      dc.width = w;
      dc.height = h;
      const dx = dc.getContext("2d")!;
      drawFit(dx, depth, w, h, fit);
      const dd = dx.getImageData(0, 0, w, h).data;
      if (view === "depth" && !exporting) {
        c.drawImage(dc, 0, 0);
        if (invert) {
          c.globalCompositeOperation = "difference";
          c.fillStyle = "white";
          c.fillRect(0, 0, w, h);
          c.globalCompositeOperation = "source-over";
        }
        return;
      }
      drawFit(c, photo, w, h, "stretch");
      for (const l of layers) {
        if (!l.enabled) continue;
        const base = c.getImageData(0, 0, w, h),
          mask = makeMask(l, w, h, dd),
          source = document.createElement("canvas"),
          fx = document.createElement("canvas");
        source.width = w;
        source.height = h;
        source.getContext("2d")?.putImageData(base, 0, 0);
        fx.width = w;
        fx.height = h;
        const fc = fx.getContext("2d", { willReadFrequently: true })!;
        if (l.type === "Low Res") {
          const unit=lowResPixels(l.value)*outScale,seed=Math.floor(l.id)>>>0;
          if(unit<=1)fc.drawImage(source,0,0);else{
            const raster=document.createElement("canvas"),rw=Math.max(1,Math.ceil(w/unit)),rh=Math.max(1,Math.ceil(h/unit));raster.width=rw;raster.height=rh;
            const rc=raster.getContext("2d",{willReadFrequently:true})!;rc.imageSmoothingEnabled=true;rc.filter="blur(.22px) saturate(.9)";rc.drawImage(source,0,0,rw,rh);rc.filter="none";
            const image=rc.getImageData(0,0,rw,rh),data=image.data,original=new Uint8ClampedArray(data);
            for(let y=0;y<rh;y++)for(let x=0;x<rw;x++){const i=(y*rw+x)*4,r=rasterHash(x,y,seed),macro=rasterHash(Math.floor(x/4),Math.floor(y/4),seed^0x85ebca6b),levels=7+macro%7,step=255/(levels-1),bias=((r>>>10)&3)-1;data[i]=Math.max(0,Math.min(255,Math.round(original[i]/step)*step+bias));data[i+1]=Math.max(0,Math.min(255,Math.round(original[i+1]/step)*step));data[i+2]=Math.max(0,Math.min(255,Math.round(original[i+2]/step)*step-bias))}rc.putImageData(image,0,0);
            fc.imageSmoothingEnabled=true;fc.filter=`blur(${Math.min(.7,unit*.025)}px)`;fc.drawImage(raster,0,0,rw,rh,0,0,w,h);fc.filter="none";fc.globalAlpha=.16;
            for(let y=0;y<rh;y+=4)for(let x=0;x<rw;x+=4){const r=rasterHash(x,y,seed^0x9e3779b9),scale=r%13<2?3:r%5===0?2:1;if(scale===1)continue;const dx=x*w/rw,dy=y*h/rh,dw=Math.min(w-dx,scale*w/rw),dh=Math.min(h-dy,scale*h/rh);fc.drawImage(raster,x,y,1,1,dx,dy,dw,dh)}fc.globalAlpha=1;
          }
          const preset=tapePresets[l.tapePreset??"off"];
          if((l.tapePreset??"off")!=="off"){
            const [wearRaw,,bleedRaw,,generation]=preset,wear=Math.min(1,wearRaw/100+(generation-1)*.08),bleed=Math.min(1,bleedRaw/100+(generation-1)*.09),snapshot=document.createElement("canvas");snapshot.width=w;snapshot.height=h;snapshot.getContext("2d")?.drawImage(fx,0,0);
            fc.clearRect(0,0,w,h);fc.filter=`blur(${Math.max(0,(generation-1)*.32+wear*.35)}px) contrast(${1-Math.min(.18,(generation-1)*.035)}) saturate(${1-Math.min(.35,(generation-1)*.07)})`;const softened=document.createElement("canvas");softened.width=w;softened.height=h;const sc=softened.getContext("2d")!;sc.filter=fc.filter;sc.drawImage(snapshot,0,0);fc.filter="none";
            fc.drawImage(softened,0,0);
            if(bleed){const shift=Math.max(1,Math.round(bleed*14));fc.globalCompositeOperation="screen";fc.globalAlpha=.08+bleed*.13;fc.drawImage(softened,shift,0);fc.globalCompositeOperation="multiply";fc.globalAlpha=.05+bleed*.08;fc.drawImage(softened,-shift*.55,0);fc.globalCompositeOperation="source-over";fc.globalAlpha=1}
          }
        } else fc.putImageData(pixelAdjustment(base,l.type,l.value,outScale),0,0);
        fc.filter = "none";
        const changed = fc.getImageData(0, 0, w, h),
          op = l.opacity / 100;
        for (let i = 0; i < mask.length; i++) {
          const m = (mask[i] / 255) * op;
          for (let k = 0; k < 3; k++)
            changed.data[i * 4 + k] =
              base.data[i * 4 + k] * (1 - m) + changed.data[i * 4 + k] * m;
        }
        c.putImageData(changed, 0, 0);
      }
      if (current && !exporting && (overlay || view === "mask")) {
        const mask = makeMask(current, w, h, dd),
          out = c.getImageData(0, 0, w, h);
        for (let i = 0; i < mask.length; i++) {
          const m = mask[i] / 255;
          if (view === "mask") {
            out.data[i * 4] =
              out.data[i * 4 + 1] =
              out.data[i * 4 + 2] =
                m * 255;
          } else {
            const a = m * 0.38;
            out.data[i * 4] = out.data[i * 4] * (1 - a) + 124 * a;
            out.data[i * 4 + 1] = out.data[i * 4 + 1] * (1 - a) + 242 * a;
            out.data[i * 4 + 2] = out.data[i * 4 + 2] * (1 - a) + 167 * a;
          }
        }
        c.putImageData(out, 0, 0);
      }
    },
    [photo, depth, fit, view, layers, current, overlay, makeMask],
  );
  useEffect(() => {
    if (ready) {
      const t = requestAnimationFrame(() => render());
      return () => cancelAnimationFrame(t);
    }
  }, [ready, render]);
  useEffect(()=>{if(photo)saveImageElement("photo",photo)},[photo]);
  useEffect(()=>{if(depth)saveImageElement("depth",depth)},[depth]);
  const load = async (
    file: File | undefined,
    setter: (i: HTMLImageElement) => void,
    label: string,
  ) => {
    if (!file) return;
    if (label === "Depth map") {
      depthHi.current = null;
      try {
        const decoded = UPNG.decode(await file.arrayBuffer());
        if (decoded.ctype === 0 && decoded.depth === 16) {
          const raw = new Uint8Array(decoded.data),
            values = new Float32Array(decoded.width * decoded.height);
          for (let p = 0; p < values.length; p++)
            values[p] = ((raw[p * 2] << 8) | raw[p * 2 + 1]) / 65535;
          depthHi.current = {
            data: values,
            width: decoded.width,
            height: decoded.height,
          };
          setDepthPrecision("16-bit · 65,536 levels");
        } else setDepthPrecision(`${decoded.depth}-bit PNG`);
      } catch {
        setDepthPrecision("8-bit browser decode");
      }
    }
    const u = URL.createObjectURL(file),
      i = new Image();
    i.onload = () => {
      setter(i);
      setReady(true);
      setNotice(
        `${label} loaded · ${i.width}×${i.height}${label === "Depth map" ? ` · ${depthHi.current ? "16-bit" : "standard"}` : ""}`,
      );
      URL.revokeObjectURL(u);
    };
    i.src = u;
  };
  const add = (type: Adjustment) => {
    const l = makeLayer(
      type,
      current
        ? { low: current.low, high: current.high, feather: current.feather }
        : {},
    );
    commit((x) => [...x, l]);
    setActive(l.id);
  };
  const undo = () => {
      const prev = history.at(-1);
      if (!prev) return;
      setFuture((f) => [layers, ...f]);
      setLayersRaw(prev);
      setHistory((h) => h.slice(0, -1));
    },
    redo = () => {
      const next = future[0];
      if (!next) return;
      setHistory((h) => [...h, layers]);
      setLayersRaw(next);
      setFuture((f) => f.slice(1));
    };
  const save = () => {
    localStorage.setItem(
      "depthlab-session",
      JSON.stringify({ layers, active, invert, fit }),
    );
    setNotice("Session saved on this device");
  };
  const reset = () => {
    if (
      layers.length > 1 &&
      !confirm("Reset this editing session? You can undo immediately after.")
    )
      return;
    commit(() => []);
    setActive(0);
    setNotice("Session reset");
  };
  const canvasPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!current) return;
    const r = e.currentTarget.getBoundingClientRect(),
      x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height;
    if (brush !== "off") {
      patchCurrent({
        strokes: [...current.strokes, { x, y, r: brushSize, mode: brush }],
      });
      return;
    }
    if (!depthData.current || !photo) return;
    const px = Math.min(
        photo.width - 1,
        Math.max(0, Math.floor(x * photo.width)),
      ),
      py = Math.min(
        photo.height - 1,
        Math.max(0, Math.floor(y * photo.height)),
      );
    let z = Math.round(depthData.current[py * photo.width + px] * 100);
    if (invert) z = 100 - z;
    patchCurrent({ low: Math.max(0, z - 7), high: Math.min(100, z + 7) });
    setNotice(`Sampled depth ${z}% · ${depthPrecision}`);
  };
  const exportImage = () => {
    const s = scale / 100;
    render(true, s);
    requestAnimationFrame(() => {
      const a = document.createElement("a"),
        mime = format === "jpg" ? "image/jpeg" : "image/png";
      a.download = `depth-edit.${format}`;
      a.href = canvasRef.current!.toDataURL(mime, quality / 100);
      a.click();
      setExportOpen(false);
      render(false, 1);
    });
  };
  const reorder = (target: number) => {
    if (dragId == null || dragId === target) return;
    commit((ls) => {
      const a = [...ls],
        from = a.findIndex((x) => x.id === dragId),
        to = a.findIndex((x) => x.id === target),
        [m] = a.splice(from, 1);
      a.splice(to, 0, m);
      return a;
    });
    setDragId(null);
  };
  const applyAiDepthControls = (raw:HTMLCanvasElement) => {
    if(!photo)return;
    const w=raw.width,h=raw.height,out=document.createElement("canvas");out.width=w;out.height=h;
    const context=out.getContext("2d",{willReadFrequently:true})!;
    context.filter=aiDepthControls.smoothing?`blur(${aiDepthControls.smoothing}px)`:"none";context.drawImage(raw,0,0);context.filter="none";
    const frame=context.getImageData(0,0,w,h),values=new Float32Array(w*h),low=aiDepthControls.near/100,high=Math.max(low+.01,aiDepthControls.far/100),mid=aiDepthControls.reliefMidpoint/100,relief=aiDepthControls.relief/100;
    for(let p=0;p<values.length;p++){let v=(frame.data[p*4]/255-low)/(high-low);v=Math.min(1,Math.max(0,v));v=Math.pow(v,aiDepthControls.gamma);values[p]=Math.min(1,Math.max(0,mid+(v-mid)*relief))}
    const photoCanvas=document.createElement("canvas");photoCanvas.width=w;photoCanvas.height=h;const pc=photoCanvas.getContext("2d",{willReadFrequently:true})!;pc.drawImage(photo,0,0,w,h);const pixels=pc.getImageData(0,0,w,h).data,luma=new Float32Array(w*h);for(let p=0;p<luma.length;p++)luma[p]=(pixels[p*4]*.2126+pixels[p*4+1]*.7152+pixels[p*4+2]*.0722)/255;
    const formRadius=Math.max(2,Math.round(Math.min(w,h)/140)),detailRadius=Math.round(aiDepthControls.detailScale),formStrength=aiDepthControls.form/100*1.5,fineStrength=aiDepthControls.fine/100,edgeStrength=aiDepthControls.edge/100*2.25,transferStrength=aiDepthControls.detailTransfer/100*1.5,threshold=aiDepthControls.detailThreshold/100,protect=aiDepthControls.protectEdges/100;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=y*w+x;let v=values[p];if(x>0&&x<w-1&&y>0&&y<h-1){const neighbors=(values[p-1]+values[p+1]+values[p-w]+values[p+w])/4,delta=values[p]-neighbors,gate=Math.min(1,Math.abs(delta)*36);v+=delta*fineStrength+delta*edgeStrength*gate;if(formStrength&&x>=formRadius&&x<w-formRadius&&y>=formRadius&&y<h-formRadius){const broad=(values[p-formRadius]+values[p+formRadius]+values[p-w*formRadius]+values[p+w*formRadius])/4;v+=(values[p]-broad)*formStrength}if(transferStrength&&x>=detailRadius&&x<w-detailRadius&&y>=detailRadius&&y<h-detailRadius){const surface=(luma[p-detailRadius]+luma[p+detailRadius]+luma[p-w*detailRadius]+luma[p+w*detailRadius])/4,rawDetail=luma[p]-surface,accepted=Math.max(0,Math.abs(rawDetail)-threshold);v+=Math.sign(rawDetail)*accepted*transferStrength*(1-gate*protect)}}v=Math.min(1,Math.max(0,v));const value=Math.round(v*255),i=p*4;frame.data[i]=frame.data[i+1]=frame.data[i+2]=value;frame.data[i+3]=255}
    context.putImageData(frame,0,0);const url=out.toDataURL("image/png"),map=new Image();map.onload=()=>{depthHi.current=null;setDepth(map);setDepthPrecision("AI · tuned Depth Anything V2 Small");setReady(true);setView("depth");setNotice(`AI depth controls applied · ${map.width}×${map.height}`)};map.src=url;
  };
  useEffect(()=>{if(rawAiDepth.current)applyAiDepthControls(rawAiDepth.current)},[aiDepthControls]);
  const generateDepth = async () => {
    if (!photo || generatingDepth) return;
    setGeneratingDepth(true);
    setGenerationProgress("Loading Depth Anything V2…");
    setNotice("Preparing the local AI depth model");
    let inferenceUrl = "";
    try {
      if (!estimator.current) {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        estimator.current = (await pipeline(
          "depth-estimation",
          "onnx-community/depth-anything-v2-small",
          {
            dtype: "q8",
            progress_callback: (event: {
              status?: string;
              progress?: number;
            }) => {
              if (event.status === "progress" && event.progress != null)
                setGenerationProgress(
                  `Downloading model · ${Math.round(event.progress)}%`,
                );
            },
          },
        )) as unknown as DepthEstimator;
      }
      setGenerationProgress("Estimating depth…");
      const input = document.createElement("canvas");
      input.width = photo.naturalWidth || photo.width;
      input.height = photo.naturalHeight || photo.height;
      input.getContext("2d")?.drawImage(photo, 0, 0, input.width, input.height);
      const inputBlob = await new Promise<Blob>((resolve, reject) =>
        input.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("Could not prepare the source image"))),
          "image/png",
        ),
      );
      inferenceUrl = URL.createObjectURL(inputBlob);
      const result = await estimator.current(inferenceUrl),
        item = Array.isArray(result) ? result[0] : result,
        source = await item.depth.toCanvas();
      const raw=document.createElement("canvas");raw.width=source.width;raw.height=source.height;raw.getContext("2d")?.drawImage(source,0,0);rawAiDepth.current=raw;applyAiDepthControls(raw);setGeneratingDepth(false);setGenerationProgress("");
    } catch (error) {
      console.error(error);
      setGeneratingDepth(false);
      setGenerationProgress("");
      setNotice(
        "AI depth generation failed · check your connection and try again",
      );
    } finally {
      if (inferenceUrl) URL.revokeObjectURL(inferenceUrl);
    }
  };
  const bars = useMemo(
    () =>
      hist.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(5, v * 100)}%` }} />
      )),
    [hist],
  );
  return (
    <main>
      <header>
        <div className="brand">
          <span className="mark">D</span>
          <span>DEPTHLAB</span>
          <span className="tag">PROTOTYPE</span>
        </div>
        <div className="header-actions">
          <button onClick={undo} disabled={!history.length}>
            ↶ Undo
          </button>
          <button onClick={redo} disabled={!future.length}>
            ↷ Redo
          </button>
          <button onClick={save}>Save</button>
          <button onClick={reset}>Reset</button>
          <button className="export" onClick={() => setExportOpen(true)}>
            Export ↗
          </button>
        </div>
      </header>
      <div className="workspace">
        <aside className="left-panel">
          <section>
            <div className="section-label">01 / SOURCE</div>
            <UploadCard
              label="Original image"
              detail="JPG, PNG or WEBP"
              preview={photo}
              onFile={(f) => load(f, setPhoto, "Photo")}
            />
            <div className="ai-depth-action">
              <div>
                <b>AI depth generator</b>
                <small>Depth Anything V2 · runs locally</small>
              </div>
              <button
                disabled={!photo || generatingDepth}
                onClick={generateDepth}
              >
                {generatingDepth ? "Working…" : "Generate"}
              </button>
              {generationProgress && <span>{generationProgress}</span>}
            </div>
            <div className="ai-depth-controls">
              <div className="ai-controls-title"><span>AI DEPTH CONTROLS</span><button onClick={()=>setAiDepthControls(aiDepthDefaults)}>Reset</button></div>
              {aiDepthGroups.map((group)=><details key={group.label} open={group.label==="Depth range"||group.label==="Depth shaping"}>
                <summary>{group.label}</summary>
                {group.items.map(([key,label,min,max,step,unit])=><label className="ai-control" key={key}>
                  <span>{label}</span><input type="range" min={min} max={max} step={step} value={aiDepthControls[key]} onChange={event=>setAiDepthControls(current=>({...current,[key]:+event.target.value}))}/><output>{aiDepthControls[key]}{unit}</output>
                </label>)}
              </details>)}
            </div>
            <div className="source-divider"><span>OR USE YOUR OWN</span></div>
            <UploadCard
              label="Depth map"
              detail="Grayscale PNG preferred"
              preview={depth}
              onFile={(f) => load(f, setDepth, "Depth map")}
            />
            {mismatch && (
              <div className="warning">
                ⚠ Dimensions differ. Choose how the depth map should fit.
              </div>
            )}
          </section>
          <section>
            <div className="section-label">02 / ADJUSTMENTS</div>
            <div className="tool-grid">
              {(
                [
                  "Blur",
                  "Exposure",
                  "Saturation",
                  "Contrast",
                  "Hue",
                  "Low Res",
                ] as Adjustment[]
              ).map((x, i) => (
                <button key={x} onClick={() => add(x)}>
                  <span>{["◎", "☼", "◑", "◒", "◉", "▦"][i]}</span>
                  {x}
                </button>
              ))}
            </div>
          </section>
        </aside>
        <section className="stage">
          <div className="stage-bar">
            <div className="segmented">
              <button
                className={view === "result" ? "active" : ""}
                onClick={() => setView("result")}
              >
                Result
              </button>
              <button
                className={view === "depth" ? "active" : ""}
                onClick={() => setView("depth")}
              >
                Depth
              </button>
              <button
                className={view === "mask" ? "active" : ""}
                onClick={() => setView("mask")}
              >
                Mask
              </button>
            </div>
            <div className="stage-actions">
              <label className="stage-invert">
                <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} />
                <span>Invert</span>
              </label>
              <select className="stage-fit" aria-label="Depth fit mode" value={fit} onChange={(e) => setFit(e.target.value as Fit)}>
                <option value="stretch">Stretch</option>
                <option value="crop">Center crop</option>
              </select>
              <button
                className={`overlay-toggle ${overlay ? "on" : ""}`}
                onClick={() => setOverlay(!overlay)}
              >
                <i /> Overlay
              </button>
            </div>
          </div>
          <div
            className={`canvas-wrap ${brush !== "off" ? "brush-cursor" : ""}`}
          >
            <canvas ref={canvasRef} onPointerDown={canvasPointer} />
            <div className="zoom">
              Click to sample depth ·{" "}
              {photo ? `${photo.width} × ${photo.height}` : "—"}
            </div>
          </div>
          {current ? (
            <div className="depth-control">
              <div className="control-head">
                <div>
                  <span className="eyebrow">
                    {current.name.toUpperCase()} · DEPTH MASK
                  </span>
                  <strong>
                    {current.low} — {current.high}%
                  </strong>
                </div>
                <div className="number-pair">
                  <input
                    aria-label="Near depth number"
                    type="number"
                    min="0"
                    max={current.high - 1}
                    value={current.low}
                    onChange={(e) => patchCurrent({ low: +e.target.value })}
                  />
                  <span>to</span>
                  <input
                    aria-label="Far depth number"
                    type="number"
                    min={current.low + 1}
                    max="100"
                    value={current.high}
                    onChange={(e) => patchCurrent({ high: +e.target.value })}
                  />
                </div>
              </div>
              <div className="histogram">
                {bars}
                <div
                  className="hist-selection"
                  style={{
                    left: `${current.low}%`,
                    width: `${current.high - current.low}%`,
                  }}
                />
              </div>
              <div className="range-shell">
                <div className="depth-gradient" />
                <div
                  className="selection"
                  style={{
                    left: `${current.low}%`,
                    width: `${current.high - current.low}%`,
                  }}
                />
                <input
                  aria-label="Near depth"
                  type="range"
                  min="0"
                  max="100"
                  value={current.low}
                  onChange={(e) =>
                    patchCurrent({
                      low: Math.min(+e.target.value, current.high - 1),
                    })
                  }
                />
                <input
                  aria-label="Far depth"
                  type="range"
                  min="0"
                  max="100"
                  value={current.high}
                  onChange={(e) =>
                    patchCurrent({
                      high: Math.max(+e.target.value, current.low + 1),
                    })
                  }
                />
              </div>
              <div className="range-labels">
                <span>NEAR</span>
                <span>MID</span>
                <span>FAR</span>
              </div>
              <div className="mask-controls">
                <Mini
                  label="Feather"
                  value={current.feather}
                  min={0}
                  max={30}
                  unit="%"
                  onChange={(v) => patchCurrent({ feather: v })}
                />
                <Mini
                  label="Expand"
                  value={current.expand}
                  min={-20}
                  max={20}
                  unit="%"
                  onChange={(v) => patchCurrent({ expand: v })}
                />
                <Mini
                  label="Smooth"
                  value={current.smooth}
                  min={0}
                  max={20}
                  unit="%"
                  onChange={(v) => patchCurrent({ smooth: v })}
                />
              </div>
            </div>
          ) : (
            <div className="depth-control empty-mask">
              Add an adjustment to create a depth mask.
            </div>
          )}
        </section>
        <aside className="right-panel">
          <div className="layers-head">
            <div>
              <span className="section-label">03 / LAYERS</span>
              <h2>Adjustment stack</h2>
            </div>
            <button onClick={() => add("Exposure")}>＋</button>
          </div>
          <div className="layers">
            {!layers.length && <div className="empty">No adjustments yet.</div>}
            {[...layers].reverse().map((l, index) => (
              <div
                draggable
                onDragStart={() => setDragId(l.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => reorder(l.id)}
                className={`layer rich ${active === l.id ? "active" : ""}`}
                key={l.id}
                onClick={() => setActive(l.id)}
              >
                <button
                  className={`eye ${l.enabled ? "visible" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    commit((ls) =>
                      ls.map((x) =>
                        x.id === l.id ? { ...x, enabled: !x.enabled } : x,
                      ),
                    );
                  }}
                >
                  ●
                </button>
                <span
                  className="mask-thumb"
                  style={{
                    background: `linear-gradient(90deg,#222 ${l.low}%,#eee ${l.low}% ${l.high}%,#222 ${l.high}%)`,
                  }}
                />
                <div>
                  <b>{l.name}</b>
                  <small>
                    {l.low}–{l.high}% · {l.opacity}%
                  </small>
                </div>
                <span className="layer-value">
                  {l.value > 0 ? "+" : ""}
                  {l.value}
                  {cfg[l.type].unit}
                </span>
                <button
                  className="remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    commit((ls) => ls.filter((x) => x.id !== l.id));
                  }}
                >
                  ×
                </button>
                {index === 0 && <em>TOP</em>}
              </div>
            ))}
          </div>
          {current && (
            <div className="properties">
              <div className="property-title">
                <input
                  className="layer-name"
                  aria-label="Layer name"
                  value={current.name}
                  onChange={(e) => patchCurrent({ name: e.target.value })}
                />
                <div>
                  <button
                    title="Duplicate"
                    onClick={() => {
                      const l = makeLayer(current.type, {
                        ...current,
                        id: undefined as never,
                        name: `${current.name} copy`,
                      });
                      commit((ls) => [...ls, l]);
                      setActive(l.id);
                    }}
                  >
                    ⧉
                  </button>
                  <button
                    onClick={() =>
                      patchCurrent(current.type === "Low Res" ? { value: cfg[current.type].initial, tapePreset: "off" } : { value: cfg[current.type].initial })
                    }
                  >
                    ↺
                  </button>
                </div>
              </div>
              <Mini
                label="Amount"
                value={current.value}
                min={cfg[current.type].min}
                max={cfg[current.type].max}
                step={cfg[current.type].step}
                unit={cfg[current.type].unit}
                onChange={(v) => patchCurrent({ value: v })}
              />
              {current.type === "Low Res" && (
                <label className="analog-tape-preset">
                  <span>Analog tape</span>
                  <select
                    value={current.tapePreset ?? "off"}
                    onChange={(event) => patchCurrent({ tapePreset: event.target.value as Layer["tapePreset"] })}
                  >
                    <option value="off">Tape effects off</option>
                    <option value="cleanVhs">Clean VHS</option>
                    <option value="wornVhs">Worn VHS</option>
                    <option value="vhsc">VHS-C camcorder</option>
                    <option value="video8">Video8 / Hi8</option>
                    <option value="security">Security tape</option>
                    <option value="broken">Broken tracking</option>
                  </select>
                </label>
              )}
              <Mini
                label="Layer opacity"
                value={current.opacity}
                min={0}
                max={100}
                unit="%"
                onChange={(v) => patchCurrent({ opacity: v })}
              />
              <button
                className="copy-mask"
                onClick={() => {
                  const other = layers.find((l) => l.id !== current.id);
                  if (other)
                    patchCurrent({
                      low: other.low,
                      high: other.high,
                      feather: other.feather,
                      expand: other.expand,
                      smooth: other.smooth,
                      strokes: other.strokes,
                    });
                }}
              >
                Copy mask from previous layer
              </button>
            </div>
          )}
          <div className="layer-note">
            Drag layers to reorder. Every layer keeps its own depth mask and
            settings.
          </div>
          <section className="right-mask-refinement">
            <div className="section-label">MASK REFINEMENT</div>
            <div className="brush-row">
              <button className={brush === "off" ? "active" : ""} onClick={() => setBrush("off")}>◎ Sample</button>
              <button className={brush === "add" ? "active" : ""} onClick={() => setBrush("add")}>＋ Add</button>
              <button className={brush === "subtract" ? "active" : ""} onClick={() => setBrush("subtract")}>− Subtract</button>
            </div>
            <label className="mini-range">
              <span>Brush size</span>
              <input type="range" min="1" max="25" value={brushSize} onChange={(e) => setBrushSize(+e.target.value)} />
              <output>{brushSize}%</output>
            </label>
            {current && current.strokes.length > 0 && <button className="text-button" onClick={() => patchCurrent({ strokes: [] })}>Clear brush mask</button>}
          </section>
        </aside>
      </div>
      <footer>
        <span className="status">
          <i /> {notice}
        </span>
        <span>DepthLab v0.2</span>
        <span>Local · non-destructive · autosafe</span>
      </footer>
      {exportOpen && (
        <div className="modal-backdrop" onClick={() => setExportOpen(false)}>
          <div className="export-modal" onClick={(e) => e.stopPropagation()}>
            <span className="section-label">EXPORT IMAGE</span>
            <h2>Finish your edit</h2>
            <label>
              Format
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                <option value="png">PNG · lossless</option>
                <option value="jpg">JPEG · smaller</option>
              </select>
            </label>
            {format === "jpg" && (
              <Mini
                label="Quality"
                value={quality}
                min={40}
                max={100}
                unit="%"
                onChange={setQuality}
              />
            )}
            <Mini
              label="Resolution"
              value={scale}
              min={25}
              max={100}
              step={25}
              unit="%"
              onChange={setScale}
            />
            <p>
              {photo ? Math.round((photo.width * scale) / 100) : 0} ×{" "}
              {photo ? Math.round((photo.height * scale) / 100) : 0}px · overlay
              excluded
            </p>
            <div>
              <button onClick={() => setExportOpen(false)}>Cancel</button>
              <button className="export" onClick={exportImage}>
                Download image
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
function UploadCard({
  label,
  detail,
  preview,
  onFile,
}: {
  label: string;
  detail: string;
  preview: HTMLImageElement | null;
  onFile: (f?: File) => void;
}) {
  return (
    <label className="upload-card">
      <input
        type="file"
        accept="image/*"
        onChange={(e) => onFile(e.target.files?.[0])}
      />
      <span
        className="thumb"
        style={preview ? { backgroundImage: `url(${preview.src})` } : undefined}
      />
      <span className="upload-copy">
        <b>{label}</b>
        <small>{detail}</small>
      </span>
      <span className="change">Change</span>
    </label>
  );
}
function Mini({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="mini">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(+e.target.value)}
      />
      <output>
        {value > 0 && min < 0 ? "+" : ""}
        {value}
        {unit}
      </output>
    </label>
  );
}
