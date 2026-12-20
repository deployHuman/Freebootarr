export class LibraryScanBusyError extends Error {
  readonly scanId: string;

  constructor(scanId: string) {
    super(`a library scan is already running: ${scanId}`);
    this.name = "LibraryScanBusyError";
    this.scanId = scanId;
  }
}

export class LibraryScanRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryScanRequestError";
  }
}
