/** Normalized error category for provider network and module operations. */
export type ProviderErrorKind =
  | "auth"
  | "rate_limited"
  | "network"
  | "timeout"
  | "server"
  | "invalid_request"
  | "invalid_response"
  | "cancelled";

/** Specific sub-classification for `invalid_request` failures. */
export type InvalidRequestReason = "structured_output_unsupported" | "reasoning_unsupported";

/** Structured error thrown across protocol, registry, and provider boundaries. */
export class ProviderProtocolError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly reason?: InvalidRequestReason;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    status?: number,
    reason?: InvalidRequestReason,
  ) {
    super(message);
    this.name = "ProviderProtocolError";
    this.kind = kind;
    this.status = status;
    this.reason = reason;
  }
}
