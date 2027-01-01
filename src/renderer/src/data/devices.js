// App 图标底色（静态字符串，供 Tailwind 扫描生成对应类）
export const APP_TONES = [
  'from-slate-500 to-slate-700',
  'from-rose-500 to-red-600',
  'from-emerald-500 to-green-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
];

// 根据手机端上报的 App id 稳定地分配图标底色
export function toneForApp(id) {
  let hash = 0;
  for (const char of String(id)) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return APP_TONES[hash % APP_TONES.length];
}
