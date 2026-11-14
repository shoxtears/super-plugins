import type { EngineInterface, Register, ThemeSetArgs } from 'claude-code'

import { makeColors } from './make-colors.js'
import { buildScene, INTENSITIES, parseScene, sceneName, SKIES, type Intensity, type Sky } from './scene'

// Night: blue-black fjord water, aurora teal for accents.
// Day: polar dawn, cool fog grays with a faint peach warmth.
const { theme, problems } = makeColors({
  label: 'Aurora Fjord',
  roles: { accent: '#2bb5a0', danger: '#d9534f', success: '#3fae6a', warning: '#d99a2b', pro: '#8f6bff' },
  light: {
    roles: { accent: '#1f7f8c' },
    gray: {
      anchors: {
        'surface-0': '#e8edf1',
        'surface-1': '#edf1f4',
        'surface-2': '#f6f8fa',
        'text-primary': '#14212c',
        'text-secondary': '#34495a',
        'text-muted': '#4f6273',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#08131d',
        'surface-1': '#0d1b27',
        'surface-2': '#122331',
        'surface-3': '#152736',
        'text-primary': '#e6f1f5',
        'text-secondary': '#b9cdd6',
        'text-muted': '#8fa7b3',
      },
    },
  },
})

type Settings = { sky: Sky; intensity: Intensity; glass: number }
const DEFAULTS: Settings = { sky: 'auto', intensity: 'normal', glass: 0.66 }
const KEY = 'settings'

const SKY_RU: Record<Sky, string> = { auto: 'по системе', night: 'ночь', dawn: 'рассвет' }
const INT_RU: Record<Intensity, string> = { calm: 'спокойно', normal: 'обычно', vivid: 'ярко', still: 'без движения' }

// Whatever an older version stored, come back with a valid Settings.
const shape = (raw: unknown): Settings => {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Settings, unknown>>
  const sky = SKIES.includes(o.sky as Sky) ? (o.sky as Sky) : DEFAULTS.sky
  const intensity = INTENSITIES.includes(o.intensity as Intensity) ? (o.intensity as Intensity) : DEFAULTS.intensity
  const glass = typeof o.glass === 'number' && o.glass >= 0 && o.glass <= 1 ? o.glass : DEFAULTS.glass
  return { sky, intensity, glass }
}

const lookOf = (s: Settings): ThemeSetArgs => ({
  colors: theme,
  backdrop: { scene: sceneName(s.sky, s.intensity), glass: { blur: 32, opacity: s.glass } },
})

const apply = async ($: EngineInterface, s: Settings) => {
  const set = await $.theme.set(lookOf(s))
  void set
  $.ui.status(undefined)
}

const describe = (s: Settings) =>
  `Aurora: небо — ${SKY_RU[s.sky]}, сияние — ${INT_RU[s.intensity]}, стекло — ${Math.round(s.glass * 100)}%`

const HELP = [
  'Использование: /aurora [параметры]',
  '  auto | night | dawn        — небо: по системе, всегда ночь, всегда рассвет',
  '  calm | normal | vivid | still — сила и скорость сияния',
  '  glass <0–100>              — непрозрачность панелей поверх фона',
  '  reset                      — вернуть по умолчанию',
  'Можно комбинировать: /aurora night vivid glass 45',
].join('\n')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
    if (unpainted !== undefined) {
      $.ui.toast(unpainted)
    }

    await $.command.register({
      name: 'aurora',
      description: 'Настроить тему Aurora Fjord: небо, яркость сияния, стекло',
      argumentHint: '[auto|night|dawn] [calm|normal|vivid|still] [glass 0-100] [reset]',
      immediate: true,
    })

    await apply($, shape(await $.store.get(KEY)))
    return next(e)
  })

  on('command.run', { command: 'aurora' }, async ($, e) => {
    const words = e.args.trim().toLowerCase().split(/\s+/).filter(Boolean)
    let s = shape(await $.store.get(KEY))

    if (words.length === 0) {
      return { text: `${describe(s)}\n\n${HELP}`, isTextDisplayOnly: true }
    }

    const unknown: string[] = []
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!
      if (w === 'reset') {
        s = { ...DEFAULTS }
      } else if (SKIES.includes(w as Sky)) {
        s = { ...s, sky: w as Sky }
      } else if (INTENSITIES.includes(w as Intensity)) {
        s = { ...s, intensity: w as Intensity }
      } else if (w === 'glass') {
        const n = Number(words[i + 1])
        if (Number.isFinite(n) && n >= 0 && n <= 100) {
          s = { ...s, glass: n / 100 }
          i++
        } else {
          unknown.push('glass (нужно число 0–100)')
        }
      } else {
        unknown.push(w)
      }
    }

    if (unknown.length > 0) {
      return { text: `Не понял: ${unknown.join(', ')}\n\n${HELP}`, isTextDisplayOnly: true }
    }

    await $.store.set(KEY, s)
    await apply($, s)
    return { text: describe(s), isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'Backdrop' }, ($, e, next) => {
    const parsed = parseScene(e.props.scene)
    if ((e.surface !== 'desktop' && e.surface !== 'mobile') || parsed === undefined) {
      return next(e)
    }
    const { Svg } = $.ui.resolve(e)
    return (
      <Svg source={buildScene(parsed.sky, parsed.intensity)} alt="Soft aurora light drifting across a clear night sky" isInteractive />
    )
  })
}
