import type { Config } from 'tailwindcss';
// 見た目の決めごとの役割の class (bg-primary・text-text-muted・rounded-medium・min-h-touch など)。npm run export:design-tokens -- --format tailwind が書き出す
import { designTokensTheme } from './design-tokens.theme';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: designTokensTheme,
  },
  plugins: [],
};

export default config;
