import type { EpixFrame, PublicFileReference, XiteLinks } from './epixframe';

export as namespace EpixFiles;

export interface PdfViewer {
  address: string;
  pins: Record<'pdf-viewer.js' | 'vendor/pdf.js' | 'vendor/pdf-worker.js', string>;
}

export interface InlineImage {
  accepts(href: string): boolean;
  bind(image: HTMLImageElement, href: string, size: number, options: {frame: EpixFrame}): void;
}

export interface FileOptions {
  frame: EpixFrame | (() => EpixFrame);
  /** Defaults to window.EpixFrame.links in the script-tag build. */
  links?: Readonly<XiteLinks>;
  inlineImage?: InlineImage;
  /** Pin a reviewed release in the consuming Xite's signed code. */
  pdfViewer?: PdfViewer;
}

export type FileReference =
  | PublicFileReference
  | {address: string; path: string; filename: string; sha512: string}
  | {address: string; watch: string}
  | {address: string; id: string};

export interface FileReader {
  name: string;
  type: string;
  size: number;
  signal: AbortSignal;
  /** End is exclusive. Streaming ranges may span at most 1 MiB. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export interface FileClient {
  parse(href: string): FileReference | null;
  accepts(href: string): boolean;
  /** Includes password links that can only open in the source Lockr. */
  acceptsLink(href: string): boolean;
  reference(address: string, path: string, sha512: string): string | null;
  isPicture(href: string): boolean;
  portableText(text: string, start?: number, end?: number): string;
  portablePaste(value: string, start: number, end: number, pasted: string): string;
  installPaste(root: Document | HTMLElement, selector?: string): () => void;
  /** Use an existing grant and local files only. Missing files reject without a prompt. */
  openLocal(href: string, signal?: AbortSignal): Promise<FileReader>;
  /** May prompt for permission to read the source Xite. */
  open(href: string, signal?: AbortSignal): Promise<FileReader>;
  mount(body: Element, options?: {manualPictures?: boolean}): void;
  close(): void;
  closeIn(body: Element): void;
}

export declare function create(options: FileOptions): FileClient;
