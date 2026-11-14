// Aurora: the moving scene behind the conversation.
// Pure SVG + CSS, no script. A clear sky with dim abstract aurora blobs
// that drift, swell and fade. Radial gradients do the softness, no blur filter.

export type Sky = 'auto' | 'night' | 'dawn'
export type Intensity = 'calm' | 'normal' | 'vivid' | 'still'

export const SKIES: readonly Sky[] = ['auto', 'night', 'dawn']
export const INTENSITIES: readonly Intensity[] = ['calm', 'normal', 'vivid', 'still']

// Speed multiplier (higher = slower) and blob opacity range per intensity (night, then dawn).
const TUNING: Record<Exclude<Intensity, 'still'>, { slow: number; lo: number; hi: number; dlo: number; dhi: number }> = {
  calm: { slow: 1.6, lo: 0.12, hi: 0.24, dlo: 0.1, dhi: 0.2 },
  normal: { slow: 1, lo: 0.2, hi: 0.38, dlo: 0.16, dhi: 0.3 },
  vivid: { slow: 0.55, lo: 0.32, hi: 0.55, dlo: 0.24, dhi: 0.42 },
}

// Each blob: center, radii, gradient, drift path (three waypoints, px) and timing.
type Blob = { cx: number; cy: number; rx: number; ry: number; g: string; path: [number, number][]; dur: number; pulse: number }
const BLOBS: Blob[] = [
  { cx: 300, cy: 220, rx: 520, ry: 380, g: 'teal', path: [[0, 0], [260, 120], [-120, 220]], dur: 26, pulse: 9 },
  { cx: 1250, cy: 180, rx: 560, ry: 360, g: 'violet', path: [[0, 0], [-300, 160], [120, 260]], dur: 32, pulse: 11 },
  { cx: 900, cy: 520, rx: 480, ry: 420, g: 'green', path: [[0, 0], [220, -200], [-280, -80]], dur: 29, pulse: 8 },
  { cx: 200, cy: 820, rx: 520, ry: 360, g: 'blue', path: [[0, 0], [300, -160], [140, 60]], dur: 35, pulse: 12 },
  { cx: 1400, cy: 820, rx: 500, ry: 380, g: 'pink', path: [[0, 0], [-260, -220], [-60, 80]], dur: 30, pulse: 10 },
  { cx: 700, cy: 120, rx: 380, ry: 260, g: 'cyan', path: [[0, 0], [180, 160], [-220, 100]], dur: 23, pulse: 7 },
]

// Night colors (bright, glowing) and dawn colors (soft pastels).
const NIGHT: Record<string, string> = {
  teal: '#2fe0c0', violet: '#8a5cff', green: '#3dff9e', blue: '#3f7bff', pink: '#ff5fb4', cyan: '#4fd8ff',
}
const DAWN: Record<string, string> = {
  teal: '#8fd9cf', violet: '#c3b0ff', green: '#a9e8c4', blue: '#a8c4ff', pink: '#ffbcd8', cyan: '#a6e4f5',
}

const gradients = (prefix: string, colors: Record<string, string>) =>
  Object.entries(colors)
    .map(
      ([name, c]) =>
        `<radialGradient id="${prefix}${name}"><stop offset="0" stop-color="${c}" stop-opacity=".7"/><stop offset=".5" stop-color="${c}" stop-opacity=".28"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`,
    )
    .join('')

const blobKeyframes = (b: Blob, i: number) => {
  const [a, m, z] = b.path
  return `@keyframes d${i} { 0% { transform: translate(${a![0]}px, ${a![1]}px) scale(1) } 33% { transform: translate(${m![0]}px, ${m![1]}px) scale(1.25, .9) } 66% { transform: translate(${z![0]}px, ${z![1]}px) scale(.85, 1.2) } 100% { transform: translate(${a![0]}px, ${a![1]}px) scale(1) } }`
}

const DAWN_RULES = `
    .sky-n { opacity: 0; } .sky-d { opacity: 1; }
    .blob { mix-blend-mode: multiply; animation-name: var(--d), glowd !important; }
    .bn { display: none; } .bd { display: inline; }`

/** The scene name a theme carries, and back. */
export const sceneName = (sky: Sky, intensity: Intensity) => `aurora-${sky}-${intensity}`
export const parseScene = (name: string): { sky: Sky; intensity: Intensity } | undefined => {
  const m = /^aurora-(auto|night|dawn)-(calm|normal|vivid|still)$/.exec(name)
  return m ? { sky: m[1] as Sky, intensity: m[2] as Intensity } : undefined
}

export const buildScene = (sky: Sky, intensity: Intensity): string => {
  const t = TUNING[intensity === 'still' ? 'normal' : intensity]
  const s = (sec: number) => `${(sec * t.slow).toFixed(1)}s`
  const dawn = sky === 'dawn' ? DAWN_RULES : sky === 'auto' ? `@media (prefers-color-scheme: light) {${DAWN_RULES}\n  }` : ''
  const still = intensity === 'still' ? '* { animation-play-state: paused !important; }' : ''

  const blobCss = BLOBS.map(
    (b, i) =>
      `.b${i} { --d: d${i}; animation: d${i} ${s(b.dur)} ease-in-out infinite, glow ${s(b.pulse)} ease-in-out infinite alternate; animation-delay: -${(i * 3.7).toFixed(1)}s; }\n  ${blobKeyframes(b, i)}`,
  ).join('\n  ')

  const blob = (b: Blob, i: number, prefix: string, cls: string) =>
    `<ellipse class="blob b${i} ${cls}" cx="${b.cx}" cy="${b.cy}" rx="${b.rx}" ry="${b.ry}" fill="url(#${prefix}${b.g})"/>`

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
<style>
  :root { color-scheme: light dark; }
  .sky-n { opacity: 1; } .sky-d { opacity: 0; }
  .bd { display: none; }

  .blob { mix-blend-mode: screen; transform-box: fill-box; transform-origin: 50% 50%; }
  @keyframes glow { from { opacity: ${t.lo} } to { opacity: ${t.hi} } }
  @keyframes glowd { from { opacity: ${t.dlo} } to { opacity: ${t.dhi} } }
  ${blobCss}
  ${dawn}
  ${still}
  @media (prefers-reduced-motion: reduce) {
    * { animation: none !important; }
  }
</style>
<defs>
  <linearGradient id="skyN" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#040812"/>
    <stop offset=".5" stop-color="#081526"/>
    <stop offset="1" stop-color="#050b16"/>
  </linearGradient>
  <linearGradient id="skyD" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#eef3f7"/>
    <stop offset=".6" stop-color="#f4f1f2"/>
    <stop offset="1" stop-color="#eaf0f5"/>
  </linearGradient>
  ${gradients('n', NIGHT)}
  ${gradients('w', DAWN)}
</defs>

<rect class="sky-n" width="1600" height="1000" fill="url(#skyN)"/>
<rect class="sky-d" width="1600" height="1000" fill="url(#skyD)"/>
<g>${BLOBS.map((b, i) => blob(b, i, 'n', 'bn')).join('')}</g>
<g>${BLOBS.map((b, i) => blob(b, i, 'w', 'bd')).join('')}</g>
</svg>`
}
