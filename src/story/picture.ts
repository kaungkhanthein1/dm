/**
 * The picture of a post, as HTML for the slide renderer: a poster in frosted glass.
 * One layout per look: clean = light and centred. settled = dark, left-aligned.
 * plain = wide. fun = a talking mascot. What stands on the glass is a scene, written
 * as data in the post: an idea from the product, never a screenshot of it.
 * Everything that differs between brands comes in as data.
 */
import { z } from "zod";
import { fontFaceCss } from "../render/fonts.js";
import type { Brand, Platform } from "../tenants/schemas.js";

// Thin line icons, 24 x 24.
const ICONS = {
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  rules: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  memory: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 4v4.5h4.5M12 8v4.3l3 1.7"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.6-3.7 3.4-5.5 7-5.5s6.4 1.8 7 5.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  chat: '<path d="M4 5h16v11H12l-4.5 4v-4H4z"/>',
  same: '<path d="M6 9.5h12M6 14.5h12"/>',
} as const;
const icon = z.enum(Object.keys(ICONS) as [keyof typeof ICONS, ...Array<keyof typeof ICONS>]);
const text = z.string().min(1).max(60);
const line = z.strictObject({ icon, text, note: text.optional() });
const amount = z.strictObject({ text, value: text });

export const sceneSchema = z.discriminatedUnion("kind", [
  /** Things that go in, and what comes out. */
  z.strictObject({ kind: z.literal("flow"), from: z.array(line).min(1).max(3), to: line }),
  /** A card in front of an earlier one. */
  z.strictObject({ kind: z.literal("stack"), back: line, front: line, tag: text }),
  /** Two amounts and what they make. */
  z.strictObject({ kind: z.literal("sum"), parts: z.tuple([amount, amount]), sign: z.enum(["−", "="]), result: amount, tag: text.optional() }),
  /** A sheet with a few lines. */
  z.strictObject({ kind: z.literal("list"), icon, title: text, rows: z.array(line).min(2).max(4) }),
]);
export type Scene = z.infer<typeof sceneSchema>;

export interface PictureInput {
  look: Platform["look"];
  size: [number, number];
  /** The first is the headline, the rest stand under it. */
  words: string[];
  scene?: Scene;
  small: string;
  name: string;
  colors: Brand["visual"]["colors"];
  logo: string;
  mascot: string;
  /** Which picture of the post, from 0. */
  n: number;
}

const safe = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const words = (s: string): string => safe(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
const svg = (name: keyof typeof ICONS): string => `<i><svg viewBox="0 0 24 24">${ICONS[name]}</svg></i>`;
const row = (x: z.infer<typeof line>, cls = ""): string => `<div class="row ${cls}">${svg(x.icon)}<div><strong>${safe(x.text)}</strong>${x.note ? `<span>${safe(x.note)}</span>` : ""}</div></div>`;

function sceneHtml(s: Scene): string {
  switch (s.kind) {
    case "flow":
      return `<div class="flow"><div class="in">${s.from.map((x) => row(x, "glass")).join("")}</div><svg class="join" viewBox="0 0 100 40" preserveAspectRatio="none">${s.from.map((_, i) => `<path d="M${((i + 0.5) * 100) / s.from.length} 0C${((i + 0.5) * 100) / s.from.length} 24 50 16 50 40"/>`).join("")}</svg>${row(s.to, "glass strong")}</div>`;
    case "stack":
      return `<div class="stack">${row(s.back, "glass")}${row(s.front, "glass strong")}<div class="tag">${svg("check")}${safe(s.tag)}</div></div>`;
    case "sum":
      return `<div class="glass sum">${s.tag ? `<div class="tag">${safe(s.tag)}</div>` : ""}<div class="parts">${s.parts.map((p) => `<div><span>${safe(p.text)}</span><strong>${safe(p.value)}</strong></div>`).join(`<em>${s.sign}</em>`)}</div><div class="total"><span>${safe(s.result.text)}</span><strong>${safe(s.result.value)}</strong></div></div>`;
    case "list":
      return `<div class="glass list"><div class="head">${svg(s.icon)}${safe(s.title)}</div>${s.rows.map((r) => row(r)).join("")}</div>`;
  }
}

export function pictureHtml(p: PictureInput): string {
  const [w, h] = p.size;
  const c = p.colors;
  const [head = "", ...rest] = p.words;
  const my = /[\u1000-\u109F]/.test(p.words.join(""));
  const dark = p.look === "settled";
  const brand = `<div class="brand">${p.logo ? `<img src="${p.logo}">` : ""}<span>${safe(p.name)}</span></div>`;
  const text = `<div class="text${p.look === "fun" && !p.scene ? " glass" : ""}"><h1 data-scale data-scale-min="34">${words(head)}</h1>${rest.map((r) => `<p>${words(r)}</p>`).join("")}</div>`;
  const small = p.small && p.scene ? `<div class="small">${safe(p.small)}</div>` : "";
  const mascot = p.look === "fun" && p.mascot ? `<img class="mascot" src="${p.mascot}">` : "";
  // Soft light behind the glass. The fun look changes it from picture to picture, so swiping feels like moving.
  const warm = p.look === "fun" && p.n % 2 === 1;
  const [ground, glow, glow2] = dark ? [c.bg, c.primary, "#1C9C8A"] : warm ? ["#FFF6E3", "#FFCF6B", c.primary] : ["#F1F8F4", c.primary, "#8FD9E8"];
  const ink = "#0B6B37";

  const looks: Record<PictureInput["look"], string> = {
    clean: `
      .card { align-items: center; text-align: center; padding: 62px 80px 0; }
      .text { margin-top: 46px; height: 280px; }
      h1 { font-size: 62px; } p { margin-top: 18px; font-size: 29px; }
      .scene { position: absolute; left: 0; right: 0; top: 456px; bottom: 74px; font-size: 32px; }`,
    settled: `
      .card { padding: 88px 88px 0; }
      .text { margin-top: 80px; height: 340px; }
      h1 { font-size: 80px; font-weight: 600; letter-spacing: -.028em; line-height: 1.1; } h1 b { font-weight: 600; }
      p { margin-top: 26px; font-size: 31px; }
      .scene { position: absolute; left: 0; right: 0; top: 590px; bottom: 130px; font-size: 34px; }`,
    plain: `
      .card { padding: 54px 60px 0; }
      .text { margin-top: 26px; }
      h1 { font-size: 46px; }
      .scene { position: absolute; left: 0; right: 0; top: 244px; bottom: 62px; font-size: 23px; }`,
    // The app covers the top edge, the right edge and the bottom fifth: words stay clear of them.
    fun: `
      .card { padding: 200px 90px 0; }
      .brand { position: absolute; left: 90px; top: 92px; }
      h1 { font-size: ${my ? 78 : 96}px; line-height: ${my ? 1.55 : 1.12}; }
      p { margin-top: 24px; font-size: 42px; }
      .text.glass { padding: 60px 64px 64px; border-radius: 64px; }
      .mascot { left: 50%; bottom: -230px; height: 1080px; transform: translateX(-50%) rotate(${p.n % 2 ? 4 : -4}deg); filter: drop-shadow(0 40px 60px #0b2a1a33); }
      ${p.scene ? `.text { height: 400px; } .mascot { left: auto; right: 10px; bottom: -400px; height: 860px; transform: rotate(-8deg); }
      .scene { position: absolute; left: 0; right: 0; top: 610px; height: 760px; font-size: 38px; }` : ""}`,
  };

  return `<!doctype html><html><head><meta charset="utf-8"><style>${fontFaceCss(my || (p.scene && /[\u1000-\u109F]/.test(JSON.stringify(p.scene))) ? "Noto Sans Myanmar" : "")}
    * { box-sizing: border-box; margin: 0; }
    body { width: ${w}px; height: ${h}px; overflow: hidden; font-family: Inter, "Noto Sans Myanmar", sans-serif; color: ${dark ? c.text : c.bg}; background: ${ground}; }
    .card { position: relative; display: flex; flex-direction: column; width: 100%; height: 100%; overflow: hidden; }
    .light { position: absolute; border-radius: 50%; }
    .l1 { width: ${w * 0.95}px; height: ${w * 0.95}px; right: -${w * 0.36}px; top: ${h * 0.2}px; background: radial-gradient(circle, ${glow}${dark ? "5c" : "8c"}, ${glow}00 68%); }
    .l2 { width: ${w * 0.9}px; height: ${w * 0.9}px; left: -${w * 0.4}px; bottom: -${h * 0.1}px; background: radial-gradient(circle, ${glow2}${dark ? "59" : "80"}, ${glow2}00 68%); }
    /* Two solid drops of light, so the glass has something to blur. */
    .d1, .d2 { background: linear-gradient(145deg, ${dark ? glow : "#ffffff"}, ${glow} 45%, ${glow2}); box-shadow: inset -12px -16px 40px #ffffff40, 0 30px 70px ${glow}55; opacity: ${dark ? 0.55 : 0.85}; }
    .brand, .text, .small { position: relative; z-index: 1; }
    .brand { display: flex; align-items: center; gap: 14px; font-size: 27px; font-weight: 650; letter-spacing: -.01em; }
    .brand img { width: 54px; height: 54px; border-radius: 14px; }
    h1 { font-weight: 700; line-height: ${my ? 1.6 : 1.14}; letter-spacing: ${my ? 0 : "-.024em"}; text-wrap: balance; }
    h1 b { color: ${dark ? c.primary : ink}; }
    p { line-height: ${my ? 1.75 : 1.4}; text-wrap: balance; color: ${dark ? c.muted : "#4A5A52"}; }
    .mascot { position: absolute; }
    .glass { background: ${dark ? "linear-gradient(150deg, #ffffff26, #ffffff0d)" : "linear-gradient(150deg, #ffffffb8, #ffffff59)"}; border: 1.5px solid ${dark ? "#ffffff38" : "#ffffffe6"}; box-shadow: 0 1.2em 3em ${dark ? "#00000059" : "#0b3a2229"}, inset 0 1px 0 ${dark ? "#ffffff40" : "#ffffff"}; -webkit-backdrop-filter: blur(26px) saturate(1.5); backdrop-filter: blur(26px) saturate(1.5); border-radius: 1.15em; }
    .strong { background: ${dark ? "linear-gradient(150deg, #ffffff3d, #ffffff1a)" : "linear-gradient(150deg, #ffffffeb, #ffffff9e)"}; }
    .scene { display: grid; place-items: center; text-align: left; }
    .scene > :not(.light) { position: relative; z-index: 1; }
    .scene i { display: grid; place-items: center; flex: none; width: 2.3em; height: 2.3em; border-radius: .72em; background: linear-gradient(145deg, ${dark ? c.primary : "#3ECB78"}, ${dark ? "#22A861" : ink}); color: ${dark ? c.bg : "#fff"}; box-shadow: 0 .4em 1em ${dark ? "#4ade8040" : "#0b6b3740"}; }
    .scene svg { width: 1.35em; height: 1.35em; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .row { display: flex; align-items: center; gap: .85em; }
    .row.glass { padding: .95em 1.3em .95em 1em; }
    .scene strong { display: block; font-weight: 650; line-height: ${my ? 1.6 : 1.3}; letter-spacing: ${my ? 0 : "-.01em"}; }
    .scene span { display: block; font-size: .8em; line-height: ${my ? 1.7 : 1.45}; color: ${dark ? "#C4D2CB" : "#4A5A52"}; }
    .tag { display: inline-flex; align-items: center; gap: .5em; padding: .4em 1em; border-radius: 99px; font-size: .74em; font-weight: 600; line-height: 1.7; background: ${dark ? c.primary : ink}; color: ${dark ? c.bg : "#fff"}; box-shadow: 0 .6em 1.6em ${dark ? "#4ade804d" : "#0b6b3747"}; }
    .tag i { width: auto; height: auto; background: none; box-shadow: none; color: inherit; } .tag svg { width: 1.2em; height: 1.2em; stroke-width: 2.6; }
    .flow { width: 25em; font-size: .94em; } .flow .in { display: flex; gap: 1em; } .flow .in .row { flex: 1; flex-direction: column; align-items: flex-start; gap: .7em; padding: 1.2em; }
    .flow .join { display: block; width: 100%; height: 3em; color: ${dark ? c.primary : ink}; } .scene .join path { stroke-width: 2; vector-effect: non-scaling-stroke; opacity: .7; }
    .flow > .row { justify-content: center; padding: 1.3em; }
    .stack { width: 25em; padding-bottom: 1.2em; } .stack .row { width: 21em; } .stack .row + .row { margin: -.55em 0 0 4em; padding: 1.5em 1.4em 1.9em; }
    .stack .tag { position: absolute; right: 1.6em; bottom: .2em; }
    .sum { width: 25em; padding: 1.7em 1.8em 1.6em; } .sum > .tag { position: absolute; top: -1.2em; left: 2.2em; }
    .sum .parts { display: flex; align-items: flex-end; justify-content: space-between; } .sum strong { font-size: 1.9em; font-variant-numeric: tabular-nums; letter-spacing: -.03em; } .sum em { font-style: normal; font-size: 1.7em; line-height: 1.7; opacity: .5; }
    .sum .total { display: flex; align-items: center; justify-content: space-between; margin-top: 1.1em; padding-top: 1em; border-top: 1.5px solid ${dark ? "#ffffff2e" : "#0b3a221f"}; } .sum .total strong { font-size: 2.7em; color: ${dark ? c.primary : ink}; }
    .list { width: 23em; padding: 1.3em 1.5em; } .list .head { display: flex; align-items: center; gap: .85em; padding-bottom: 1em; font-weight: 650; }
    .list .row { padding: .62em 0; border-top: 1.5px solid ${dark ? "#ffffff24" : "#0b3a2217"}; } .list .row i { width: 1.7em; height: 1.7em; border-radius: 50%; background: ${dark ? "#ffffff1f" : "#0b6b3717"}; color: ${dark ? c.primary : ink}; box-shadow: none; } .list .row svg { width: 1em; height: 1em; stroke-width: 2.2; }
    .list .row > div { flex: 1; display: flex; align-items: baseline; justify-content: space-between; gap: 1em; } 
    .small { position: absolute; right: 40px; bottom: 34px; font-size: 20px; color: ${dark ? c.muted : "#5B6B63"}; }
    ${looks[p.look]}
    ${p.look === "fun" ? ".small { right: 90px; top: 104px; bottom: auto; font-size: 25px; }" : ""}
  </style></head><body><div class="card"><div class="light l1"></div><div class="light l2"></div>${brand}${mascot}${text}${
    p.scene ? `<div class="scene"><div class="light d1" style="position:absolute;width:7.5em;height:7.5em;right:4em;top:.4em"></div><div class="light d2" style="position:absolute;width:4.6em;height:4.6em;left:3.4em;bottom:1em"></div>${sceneHtml(p.scene)}</div>` : ""
  }${small}</div></body></html>`;
}
