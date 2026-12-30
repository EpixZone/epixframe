export as namespace EpixSave;

export interface SaveOptions {
  reader: {
    size: number;
    signal: AbortSignal;
    read(start: number, end: number): Promise<Uint8Array>;
  };
  name: string;
  /** Verify that an isolated Xite origin is controlled by the signed worker. */
  controlPage(): Promise<void>;
  progress?(bytesWritten: number, totalBytes: number): void;
}

/** Stream the verified reader into an explicit browser download. */
export declare function saveFile(options: SaveOptions): Promise<void>;
