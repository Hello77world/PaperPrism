declare module 'node:fs' {
  export interface Stats {
    isFile(): boolean;
  }
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export interface ReadStream {
    pipe(dest: unknown): unknown;
  }
  export function existsSync(p: string): boolean;
  export function statSync(p: string): Stats;
  export function mkdirSync(p: string, options?: { recursive?: boolean }): void;
  export function readdirSync(p: string, options: { withFileTypes: true }): Dirent[];
  export function copyFileSync(src: string, dest: string): void;
  export function readFileSync(p: string, encoding: 'utf-8'): string;
  export function createReadStream(p: string): ReadStream;
}

declare module 'node:path' {
  export function dirname(p: string): string;
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function extname(p: string): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}

interface ImportMeta {
  url: string;
}
