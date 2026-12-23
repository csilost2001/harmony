/**
 * 試験用: 同梱のサンプル (examples/<名前>/) の設計 JSON を、ブラウザなしで読む (#1768 の U-1・U-5・U-9)。書き込まない。
 * shared は node の型を持たないので、読む道具 (node:fs) は試験の側で読み込んで渡す:
 *   const fs = (await import("node:fs" as string)) as SampleFs;
 *   const samples = bundledSamples(fs);
 * サンプルを足したら、BUNDLED_SAMPLES に名前を足す。
 */
export interface SampleFs { readFileSync(p: URL, enc: "utf8"): string; readdirSync(p: URL): string[]; existsSync(p: URL): boolean }

export const BUNDLED_SAMPLES = ["diary", "english-learning", "english-learning-tailwind", "household-budget", "realestate", "retail"] as const;

export interface SampleFile { name: string; text: string; data: Record<string, unknown> }

export interface BundledSample {
  name: string;
  /** データフォルダの下の 1 つのフォルダの JSON (名前の順)。無ければ空 */
  dir(dir: string): SampleFile[];
  /** データフォルダの直下の 1 つのファイル。無ければ undefined */
  file(file: string): unknown;
}

export function bundledSamples(fs: SampleFs): BundledSample[] {
  const root = new URL("../../../examples/", import.meta.url);
  return BUNDLED_SAMPLES.map((name) => {
    const harmony = JSON.parse(fs.readFileSync(new URL(`${name}/harmony.json`, root), "utf8")) as { dataDir?: string };
    const dataDir = new URL(`${name}/${harmony.dataDir ? `${harmony.dataDir}/` : ""}`, root);
    return {
      name,
      dir(dir: string) {
        const d = new URL(`${dir}/`, dataDir);
        if (!fs.existsSync(d)) return [];
        return fs.readdirSync(d).filter((f) => f.endsWith(".json")).sort().map((f) => {
          const text = fs.readFileSync(new URL(f, d), "utf8");
          return { name: f, text, data: JSON.parse(text) as Record<string, unknown> };
        });
      },
      file(file: string) {
        const p = new URL(file, dataDir);
        return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : undefined;
      },
    };
  });
}
