import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const config = [
  { ignores: ['.next/', 'out/', 'coverage/', 'playwright-report/', 'test-results/', 'marketing/', 'next-env.d.ts'] },
  ...nextVitals,
  ...nextTypescript,
  // This rule is for the old Pages Router. The root layout already covers every page.
  { rules: { '@next/next/no-page-custom-font': 'off' } },
];

export default config;
