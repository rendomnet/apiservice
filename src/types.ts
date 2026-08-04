// Interfaces
interface OAuthToken {
  access_token: string;
  expires_in: number;
  id_token: string;
  refresh_token: string;
  scope: string;
  token_type: string;
}

interface Token {
  accountId: string;
  access_token: string;
  refresh_token: string;
  provider: string;
  enabled?: boolean;
  updatedAt?: string;
  primary?: boolean;
}

interface AccountData {
  lastRequestTime?: number;
  lastFailed?: boolean;
  token?: Token;
}

interface DelayStrategy {
  calculate: (attempt: number, response?: any) => number;
}

interface ApiServiceLogger {
  debug?(message: string, ...args: unknown[]): void;
  warn?(message: string, ...args: unknown[]): void;
  error?(message: string, ...args: unknown[]): void;
}

type QueryParams =
  | URLSearchParams
  | Record<string, unknown>;

type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface ApiCallParams {
  accountId: string;
  method: HttpMethod;
  /** Path relative to `base`. Set `base` explicitly when targeting another origin. */
  route: string;
  base?: string;
  body?: object;
  data?: object;
  headers?: Record<string, string>;
  queryParams?: QueryParams;
  accessToken?: string;
  useAuth?: boolean;
  noContentType?: boolean;
  contentType?: string;
  cacheTime?: number;
  /** Internal cache/deduplication scope for authenticated requests. */
  authCacheKey?: string;
  /**
   * Share an in-flight idempotent request with concurrent callers.
   * Defaults to true for GET and HEAD requests without streaming or cancellation.
   */
  dedupe?: boolean;
  files?: File[];
  abortSignal?: AbortSignal;
  onStream?: (chunk: string) => void;
}

interface HookSettings {
  /**
   * Whether to retry the API call when this hook is triggered
   */
  shouldRetry: boolean;
  
  /**
   * Whether to apply delay between retries
   */
  useRetryDelay: boolean;
  
  /**
   * The maximum number of retry attempts for this status code
   */
  maxRetries?: number;
  
  /**
   * Wait for an existing hook to complete before starting a new one
   * Useful for avoiding duplicate refresh token calls
   */
  preventConcurrentCalls?: boolean;
  
  /**
   * The main handler function called when this status code is encountered
   * Return an object to update the API call parameters for the retry
   */
  handler: (accountId: string, response: any) => Promise<any>;
  
  /**
   * Called when all retry attempts for this status code have failed
   */
  onMaxRetriesExceeded?: (accountId: string, error: any) => Promise<void>;
  
  /**
   * Called when the handler function throws an error
   */
  onHandlerError?: (accountId: string, error: any, type: HookErrorType) => Promise<void>;
  
  /**
   * Custom strategy for calculating delay between retries
   */
  delayStrategy?: DelayStrategy;
  
  /**
   * Maximum delay in milliseconds between retries
   */
  maxDelay?: number;
}

type HookErrorType = 'INVALID_CREDENTIALS' | 'HANDLER_ERROR' | 'NETWORK_ERROR' | 'UNKNOWN';

type StatusCode = string | number;

interface AuthProvider {
  /**
   * Returns headers or other auth data for a request
   */
  getAuthHeaders(accountId?: string): Promise<Record<string, string>>;
  /**
   * Identifies the authenticated principal for cache and request deduplication.
   * Providers serving more than one user should implement this method.
   */
  getAuthCacheKey?(accountId?: string): Promise<string | undefined>;
  /**
   * Refresh credentials for an account. The promise must resolve only after
   * getAuthHeaders() can return the refreshed credentials.
   */
  refreshAuth?(accountId?: string, context?: AuthRefreshContext): Promise<void>;
  /**
   * Legacy token refresh contract. Prefer refreshAuth().
   * @deprecated Implement refreshAuth() instead.
   */
  refresh?(refreshToken: string, accountId?: string): Promise<any>;
}

interface AuthRefreshContext {
  error?: unknown;
  response?: unknown;
}

interface ApiKeyAuthProviderOptions {
  apiKey: string;
  headerName?: string;
  queryParamName?: string;
}

interface BasicAuthProviderOptions {
  username: string;
  password: string;
}

type TokenService = {
  get: (accountId?: string) => Promise<Token>;
  set: (token: Partial<Token>, accountId?: string) => Promise<void>;
  refresh?: (refreshToken: string, accountId?: string) => Promise<OAuthToken>;
};

export type {
  OAuthToken,
  DelayStrategy,
  ApiServiceLogger,
  QueryParams,
  HttpMethod,
  Token,
  AccountData,
  ApiCallParams,
  HookSettings,
  StatusCode,
  AuthProvider,
  AuthRefreshContext,
  ApiKeyAuthProviderOptions,
  BasicAuthProviderOptions,
  TokenService,
  HookErrorType,
};
