/** Exit codes are part of the public contract: CI and agent hooks rely on them. */
export const ExitCode = {
  /** Everything matched (or the command succeeded). */
  Ok: 0,
  /** `pin check` found behavior changes. */
  Changed: 1,
  /** Bad usage or an invalid pin.yaml. */
  Usage: 2,
  /** pin-anything itself failed (a bug, or the app could not be started). */
  Internal: 3,
} as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** An error meant for the user: printed without a stack trace. */
export class PinError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode = ExitCode.Usage,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = "PinError";
  }
}
