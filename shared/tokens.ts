// Impulse's palette, for a client that cannot read the web client's stylesheet: the Android app (mobile/). The
// values are those of web/src/styles.css, where the web client keeps them as CSS variables, and a test
// (tests/tokens.test.ts) holds the two equal, so ink on paper is one ink and one paper everywhere.

export interface Palette {
  ink: string
  inkSoft: string
  /** Small print and placeholders. */
  inkFaint: string
  /** The edge of a field or an off switch. */
  field: string
  paper: string
  mist: string
  line: string
  good: string
  bad: string
  /** Cards, fields and menus on the paper. */
  surface: string
  /** A filled red button: white text on it, in both themes. */
  danger: string
  /** A switch that is on. */
  on: string
}

export const LIGHT: Palette = {
  ink: '#16171a',
  inkSoft: '#55575d',
  inkFaint: '#696b71',
  field: '#8e9095',
  paper: '#fbfbfa',
  mist: '#f2f2f0',
  line: '#e6e6e4',
  good: '#1f7a4d',
  bad: '#b4372f',
  surface: '#ffffff',
  danger: '#b4372f',
  on: '#16171a',
}

export const DARK: Palette = {
  ink: '#ededee',
  inkSoft: '#a6a8ad',
  inkFaint: '#8b8d93',
  field: '#6f7177',
  paper: '#111214',
  mist: '#1d1e21',
  line: '#2c2d31',
  good: '#4cc38a',
  bad: '#f2716a',
  surface: '#18191c',
  danger: '#c4382e',
  on: '#21a35b',
}
