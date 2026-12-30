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

export interface PlaybackChoices {
  captions: {
    label: string;
    lang: string;
    read(signal?: AbortSignal): Promise<Uint8Array>;
  }[];
  sources: {
    label: string;
    type: string;
    size: number;
    open(signal?: AbortSignal): Promise<FileReader>;
  }[];
}

export interface FileReader {
  name: string;
  type: string;
  size: number;
  signal: AbortSignal;
  /** Optional, verified references. Accessing the list does not load its files. */
  playback?: PlaybackChoices;
  /** End is exclusive. Streaming ranges may span at most 1 MiB. */
  read(start: number, end: number): Promise<Uint8Array>;
}

export interface AttachmentCodeMirror {
  getValue(): string;
  getCursor(which: 'to'): {line: number; ch: number};
  indexFromPos(pos: {line: number; ch: number}): number;
  posFromIndex(index: number): {line: number; ch: number};
  replaceRange(text: string, from: {line: number; ch: number}, to: {line: number; ch: number}, origin: string): void;
  getWrapperElement?(): HTMLElement;
  getOption?(name: 'readOnly'): boolean | string | undefined;
  save?(): void;
}

export interface AttachmentOptions {
  /** Trusted main Lockr address. Defaults to the configured PDF viewer Xite. */
  address?: string;
  getCodeMirror?(editor: HTMLElement): AttachmentCodeMirror | null | undefined;
  /** Insert the toolbar in a custom position outside the editable content. */
  mount?(editor: HTMLElement, toolbar: HTMLElement): void;
  onBusy?(editor: HTMLElement, busy: boolean): void;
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
  /** Bind a single editor or matching editors under a root. Returns a cleanup function. */
  installAttachments(root: Document | HTMLElement, selector?: string | null, options?: AttachmentOptions): () => void;
  attachmentsPending(container: Document | HTMLElement): boolean;
  cancelAttachments(container: Document | HTMLElement): void;
  /** Use an existing grant and local files only. Missing files reject without a prompt. */
  openLocal(href: string, signal?: AbortSignal): Promise<FileReader>;
  /** Explicitly request the separate signed JPEG for a public Lockr image or video. */
  thumbnail(href: string, signal?: AbortSignal): Promise<{blob: Blob; sha512: string}>;
  /** May prompt for permission to read the source Xite. */
  open(href: string, signal?: AbortSignal): Promise<FileReader>;
  mount(body: Element, options?: {manualPictures?: boolean}): void;
  close(): void;
  closeIn(body: Element): void;
}

export declare function create(options: FileOptions): FileClient;
