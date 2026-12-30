export as namespace EpixPlayback;

export interface Caption {
  label: string;
  lang: string;
  /** Return a verified UTF-8 WebVTT file up to 1 MiB. */
  read(signal: AbortSignal): Promise<Uint8Array>;
}

export interface MediaSource {
  /** A local object or worker URL made by the host's verified reader. */
  src: string;
  transfer?: MediaTransfer;
  close?(): void;
}

export interface Alternative {
  label: string;
  /** Report asynchronous range failures through fail, even after opening. */
  open(signal: AbortSignal, fail: (error: unknown) => void): Promise<MediaSource>;
}

export interface PlaybackOptions {
  player: HTMLMediaElement;
  container: HTMLElement;
  signal: AbortSignal;
  captions?: Caption[];
  sources?: Alternative[];
  onStatus(message: string): void;
  onError(error: Error): void;
  onSource?(file: MediaSource): void;
}

/** Bind once after setting player.src. Route original reader failures to fail. */
export declare function attach(options: PlaybackOptions): {fail(error: unknown): void};
export declare function diagnosis(error: unknown): string;
export declare function validateVtt(bytes: Uint8Array): boolean;

export interface TransferOptions {
  size: number;
  /** File path, or the directory prefix for numbered 1 MiB parts. */
  path: string;
  objects?: ("h" | ".")[];
  /** Additional stored bytes per numbered part, if sealed. */
  objectOverhead?: number;
  signal: AbortSignal;
  request(command: "fileTransferStats", params: {inner_path: string; offset: number}): Promise<unknown>;
}

export declare class MediaTransfer {
  constructor(options: TransferOptions);
  readonly signal: AbortSignal;
  readonly complete: boolean;
  queue(start: number, end: number): void;
  begin(index: number, offset?: number): void;
  /** Confirm a whole stored object, never just one range. */
  verified(index: number): void;
  served(start: number, end: number): void;
}

/** Mount the Epix transport and diagnostics before setting the media URL. */
export declare function mountPlayback(container: HTMLElement, type: string, transfer: MediaTransfer): HTMLMediaElement;
/** Omit transfer to restore the original source. */
export declare function switchTransfer(player: HTMLMediaElement, transfer?: MediaTransfer): void;
