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
