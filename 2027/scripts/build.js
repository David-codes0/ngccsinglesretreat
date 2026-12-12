import { copyFile, mkdir } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const fonts = {
  dm: ['@fontsource-variable/dm-sans', 'dm-sans-latin-wght-normal.woff2'],
  cg: ['@fontsource/cormorant-garamond', 'cormorant-garamond-latin-600-normal.woff2', 'cormorant-garamond-latin-600-italic.woff2'],
};

await Promise.all(Object.entries(fonts).map(async ([directory, [pkg, ...files]]) => {
  const output = new URL(`public/fonts/${directory}/`, root);
  await mkdir(output, { recursive: true });
  await Promise.all(files.map(file => copyFile(new URL(`node_modules/${pkg}/files/${file}`, root), new URL(file, output))));
}));
