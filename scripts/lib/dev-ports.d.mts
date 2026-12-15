/** scripts/lib/dev-ports.mjs の型 (vite.config.ts・playwright の設定・e2e から読むため) */
export declare const MAIN_PORTS: Readonly<{ frontend: number; backend: number; lockdownFrontend: number; lockdownBackend: number }>;
export declare function findWorkTree(cwd?: string): { root: string; linked: boolean } | null;
export declare function devPorts(opts?: { cwd?: string; env?: Record<string, string | undefined> }): {
  frontend: number;
  backend: number;
  lockdownFrontend: number;
  lockdownBackend: number;
  root: string | null;
  linked: boolean;
};
export declare function isUnder(root: string, target: string): boolean;
export declare function nestedWorkTrees(root: string): string[];
export declare function belongsToTree(root: string, cwd: string, others?: string[]): boolean;
