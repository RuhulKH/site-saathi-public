export type PutOptions = {
  /** Reject the write once more than this many bytes arrive. */
  maxBytes?: number;
};

export type PutResult = {
  size: number;
  sha256: string;
};

/**
 * Domain code sees only keys, never absolute paths, so moving to an S3 compatible
 * bucket later means a new implementation plus a copy.
 */
export interface FileStore {
  put(key: string, source: AsyncIterable<Uint8Array>, options?: PutOptions): Promise<PutResult>;
  getStream(key: string): Promise<ReadableStream<Uint8Array>>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

export class FileTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`File is larger than ${maxBytes} bytes`);
    this.name = "FileTooLargeError";
  }
}
