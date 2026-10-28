export type SemanticColor =
  | 'neutral'
  | 'danger'
  | 'warning'
  | 'success'
  | 'info'
  | 'slate'
  | 'red'
  | 'orange'
  | 'amber'
  | 'emerald'
  | 'green'
  | 'blue'
  | 'indigo'
  | 'purple'
  | 'pink'
  | 'teal'
  | 'cyan';

const PRIMARY_SCALE = {
  bg50: 'color-mix(in srgb, var(--ew-primary-tint) 70%, var(--ew-surface))',
  bg100: 'color-mix(in srgb, var(--ew-primary-tint) 88%, var(--ew-surface))',
  text700: 'var(--ew-primary)',
  text800: 'var(--ew-primary-hover)',
  border100: 'color-mix(in srgb, var(--ew-primary) 18%, transparent)',
  border200: 'color-mix(in srgb, var(--ew-primary) 26%, transparent)',
};

const SECONDARY_SCALE = {
  bg50: 'color-mix(in srgb, var(--ew-secondary-tint) 70%, var(--ew-surface))',
  bg100: 'color-mix(in srgb, var(--ew-secondary-tint) 88%, var(--ew-surface))',
  text700: 'var(--ew-secondary)',
  text800: 'var(--ew-secondary)',
  border100: 'color-mix(in srgb, var(--ew-secondary) 18%, transparent)',
  border200: 'color-mix(in srgb, var(--ew-secondary) 26%, transparent)',
};

const TERTIARY_SCALE = {
  bg50: 'color-mix(in srgb, var(--ew-tertiary-tint) 70%, var(--ew-surface))',
  bg100: 'color-mix(in srgb, var(--ew-tertiary-tint) 88%, var(--ew-surface))',
  text700: 'var(--ew-tertiary)',
  text800: 'var(--ew-tertiary)',
  border100: 'color-mix(in srgb, var(--ew-tertiary) 18%, transparent)',
  border200: 'color-mix(in srgb, var(--ew-tertiary) 26%, transparent)',
};

const ERROR_SCALE = {
  bg50: 'color-mix(in srgb, var(--ew-error-tint) 70%, var(--ew-surface))',
  bg100: 'color-mix(in srgb, var(--ew-error-tint) 88%, var(--ew-surface))',
  text700: 'var(--ew-error)',
  text800: 'var(--ew-error)',
  border100: 'color-mix(in srgb, var(--ew-error) 18%, transparent)',
  border200: 'color-mix(in srgb, var(--ew-error) 26%, transparent)',
};

const NEUTRAL_SCALE = {
  bg50: 'var(--ew-surface-low)',
  bg100: 'var(--ew-surface-container)',
  text700: 'var(--ew-text-secondary)',
  text800: 'var(--ew-text-primary)',
  border100: 'var(--ew-outline-soft)',
  border200: 'var(--ew-outline-soft)',
};

const COLOR_MAP: Record<string, typeof PRIMARY_SCALE> = {
  neutral: NEUTRAL_SCALE,
  danger: ERROR_SCALE,
  warning: TERTIARY_SCALE,
  success: PRIMARY_SCALE,
  info: SECONDARY_SCALE,
  slate: NEUTRAL_SCALE,
  red: ERROR_SCALE,
  orange: TERTIARY_SCALE,
  amber: TERTIARY_SCALE,
  emerald: PRIMARY_SCALE,
  green: PRIMARY_SCALE,
  teal: PRIMARY_SCALE,
  cyan: PRIMARY_SCALE,
  blue: SECONDARY_SCALE,
  indigo: SECONDARY_SCALE,
  purple: SECONDARY_SCALE,
  pink: SECONDARY_SCALE,
};

export function getColorMap(color?: string) {
  if (!color) return COLOR_MAP.slate;
  return COLOR_MAP[color] || COLOR_MAP.slate;
}
