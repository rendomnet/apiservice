export type ProviderApiErrorCode =
  | 'ACCOUNT_ID_REQUIRED'
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_DISABLED'
  | 'ACCOUNT_PROVIDER_MISMATCH'
  | 'CREDENTIALS_MISSING'
  | 'TOKEN_REFRESH_FAILED'
  | 'REAUTHORIZATION_REQUIRED'
  | 'OPEN_LINK_UNAVAILABLE'
  | 'OAUTH_LINK_OPEN_FAILED'
  | 'REQUEST_ABORTED'
  | 'CONNECTION_TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'REQUEST_FORBIDDEN'
  | 'REQUEST_FAILED'
  | 'UNKNOWN_ERROR';

export type ProviderApiErrorPhase =
  | 'account'
  | 'request'
  | 'refresh'
  | 'authorization';

export interface ProviderApiErrorOptions {
  code: ProviderApiErrorCode;
  message: string;
  provider: string;
  accountId?: string;
  phase: ProviderApiErrorPhase;
  status?: number;
  retryable?: boolean;
  cause?: unknown;
  data?: unknown;
}

export class ProviderApiError extends Error {
  readonly code: ProviderApiErrorCode;
  readonly provider: string;
  readonly accountId?: string;
  readonly phase: ProviderApiErrorPhase;
  readonly status?: number;
  readonly retryable: boolean;
  readonly cause?: unknown;
  readonly data?: unknown;

  constructor(options: ProviderApiErrorOptions) {
    super(options.message);
    this.name = 'ProviderApiError';
    this.code = options.code;
    this.provider = options.provider;
    this.accountId = options.accountId;
    this.phase = options.phase;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.cause = options.cause;
    this.data = options.data;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
