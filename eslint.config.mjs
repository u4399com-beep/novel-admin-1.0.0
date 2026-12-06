import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  {
    ignores: [
      "node_modules/**",
      "mini-services/**",
      "scripts/**",
      "docs/**",
      "db/**",
      ".next/**",
      "next-env.d.ts",
    ],
  },
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // react-hooks v6 实验规则：对「装载即拉取（fetch-on-mount）」模式误报
      // （async 装载回调里的 setState 是官方推荐模式，见 react.dev fetch-in-effect）
      "react-hooks/set-state-in-effect": "off",
    },
  },
];

export default eslintConfig;
