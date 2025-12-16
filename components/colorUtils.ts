// Centralized semantic color map to avoid Tailwind dynamic class names.
// Keep in sync with enum seed colors (slate/red/orange/amber/emerald/blue/indigo/purple/pink/teal/cyan).

export type SemanticColor =
  | 'slate'
  | 'red'
  | 'orange'
  | 'amber'
  | 'emerald'
  | 'blue'
  | 'indigo'
  | 'purple'
  | 'pink'
  | 'teal'
  | 'cyan';

const COLOR_MAP: Record<string, {
  bg50: string;
  bg100: string;
  text700: string;
  text800: string;
  border100: string;
  border200: string;
}> = {
  slate:   { bg50: '#f8fafc', bg100: '#f1f5f9', text700: '#334155', text800: '#1f2937', border100: '#e2e8f0', border200: '#cbd5e1' },
  red:     { bg50: '#fef2f2', bg100: '#fee2e2', text700: '#b91c1c', text800: '#991b1b', border100: '#fee2e2', border200: '#fecaca' },
  orange:  { bg50: '#fff7ed', bg100: '#ffedd5', text700: '#c2410c', text800: '#9a3412', border100: '#ffedd5', border200: '#fed7aa' },
  amber:   { bg50: '#fffbeb', bg100: '#fef3c7', text700: '#b45309', text800: '#92400e', border100: '#fef3c7', border200: '#fde68a' },
  emerald: { bg50: '#ecfdf5', bg100: '#d1fae5', text700: '#047857', text800: '#065f46', border100: '#d1fae5', border200: '#a7f3d0' },
  blue:    { bg50: '#eff6ff', bg100: '#dbeafe', text700: '#1d4ed8', text800: '#1e40af', border100: '#dbeafe', border200: '#bfdbfe' },
  indigo:  { bg50: '#eef2ff', bg100: '#e0e7ff', text700: '#4338ca', text800: '#3730a3', border100: '#e0e7ff', border200: '#c7d2fe' },
  purple:  { bg50: '#faf5ff', bg100: '#f3e8ff', text700: '#7e22ce', text800: '#6b21a8', border100: '#f3e8ff', border200: '#e9d5ff' },
  pink:    { bg50: '#fdf2f8', bg100: '#fce7f3', text700: '#be185d', text800: '#9d174d', border100: '#fce7f3', border200: '#fbcfe8' },
  teal:    { bg50: '#f0fdfa', bg100: '#ccfbf1', text700: '#0f766e', text800: '#115e59', border100: '#ccfbf1', border200: '#99f6e4' },
  cyan:    { bg50: '#ecfeff', bg100: '#cffafe', text700: '#0e7490', text800: '#155e75', border100: '#cffafe', border200: '#a5f3fc' },
};

export function getColorMap(color?: string) {
  if (!color) return COLOR_MAP.slate;
  return COLOR_MAP[color] || COLOR_MAP.slate;
}

