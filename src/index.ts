import { 
  AuthProvider,
  ApiCallParams,
  HookSettings,
  StatusCode,
  Token,
  OAuthToken,
  ApiServiceLogger,
  HttpMethod,
} from './types';
import { ApiKeyAuthProvider } from './ApiKeyAuthProvider';
import {
  CacheManager,
  RetryManager,
  HookManager,
  HttpClient,
  AccountManager
} from './components';

function toUrlSearchParams(queryParams?: URLSearchParams | Record<string, unknown>): URLSearchParams {
  if (!queryParams) {
    return new URLSearchParams();
  }

  if (queryParams instanceof URLSearchParams) {
    return new URLSearchParams(queryParams);
  }

  const urlParams = new URLSearchParams();
  Object.entries(queryParams).forEach(([key, value]) => {
    if (value === null || value === undefined) return;
    urlParams.set(key, String(value));
  });
  return urlParams;
}

const HTTP_METHODS = new Set<HttpMethod>(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

function normalizeHttpMethod(method: unknown): HttpMethod {
  if (typeof method !== 'string' || method.trim() === '') {
    throw new TypeError('[ApiService] HTTP method is required');
  }

  const normalizedMethod = method.toUpperCase() as HttpMethod;
  if (!HTTP_METHODS.has(normalizedMethod)) {
    throw new TypeError(`[ApiService] Unsupported HTTP method: ${method}`);
  }

  return normalizedMethod;
}

/**
 * ApiService - Core API service for making authenticated API calls
 * with caching, retry, and hook support.
 */
class ApiService {
  public provider: string; // Service provider name
  private authProvider: AuthProvider;
  private baseUrl: string = ''; // Default base URL
  
  // Component managers
  private cacheManager: CacheManager;
  private retryManager: RetryManager;
  private hookManager: HookManager;
  protected httpClient: HttpClient;
  private accountManager: AccountManager;
  private inFlightRequests = new Map<string, Promise<any>>();
  private logger?: ApiServiceLogger;
  
  // Default max attempts for API calls
  private maxAttempts = 10;

  constructor() {
    this.provider = '';
    this.authProvider = {} as AuthProvider;
    
    // Initialize component managers
    this.cacheManager = new CacheManager();
    this.retryManager = new RetryManager();
    this.hookManager = new HookManager();
    this.httpClient = new HttpClient();
    this.accountManager = new AccountManager();
  }

  /**
   * Setup the API service
   */
  public setup({
    provider,
    authProvider,
    hooks = {},
    cacheTime,
    baseUrl = '',
    httpClient,
    logger,
  }: {
    provider: string;
    authProvider: AuthProvider;
    hooks?: Record<StatusCode, HookSettings | null>;
    cacheTime: number;
    baseUrl?: string;
    httpClient?: HttpClient;
    logger?: ApiServiceLogger;
  }) {
    this.provider = provider;
    this.authProvider = authProvider;
    this.baseUrl = baseUrl;
    this.logger = logger;
    
    if (httpClient) {
      this.httpClient = httpClient;
    }
    this.httpClient.setLogger?.(logger);
    this.hookManager.setLogger?.(logger);
    
    // Create a copy of hooks to avoid modifying the input
    const finalHooks: Record<StatusCode, HookSettings> = {};
    
    // Apply default 401 handler if:
    // 1. No 401 hook is explicitly defined (or is explicitly null)
    // 2. AuthProvider has a refresh method
    if (
      hooks[401] === undefined &&
      (typeof this.authProvider.refreshAuth === 'function' || typeof this.authProvider.refresh === 'function')
    ) {
      finalHooks[401] = this.createDefaultAuthRefreshHandler();
    }
    
    // Add user-defined hooks (skipping null/undefined values)
    for (const [statusCode, hook] of Object.entries(hooks)) {
      if (hook) {
        finalHooks[statusCode] = hook;
      }
    }
    
    // Set the hooks if we have any
    if (Object.keys(finalHooks).length > 0) {
      this.hookManager.setHooks(finalHooks);
    }
    
    if (typeof cacheTime !== 'undefined') {
      this.cacheManager.setCacheTime(cacheTime);
    }
  }
  
  /**
   * Create a default handler for 401 (Unauthorized) errors
   * that implements standard credential refresh behavior
   */
  private createDefaultAuthRefreshHandler(): HookSettings {
    return {
      shouldRetry: true,
      useRetryDelay: false,
      preventConcurrentCalls: true,
      maxRetries: 1,
      handler: async (accountId, response) => {
        try {
          this.logger?.debug?.(`Refreshing authentication for ${accountId}`);
          if (this.authProvider.refreshAuth) {
            await this.authProvider.refreshAuth(accountId, { response });
            return {};
          }
          if (!this.authProvider.refresh) {
            throw new Error('No refresh method available on auth provider');
          }
          // Preserve the documented legacy signature while providers migrate to refreshAuth().
          await this.authProvider.refresh('', accountId);
          return {};
        } catch (error) {
          this.logger?.warn?.(`Auth refresh failed for ${accountId}`, error);
          throw error;
        }
      },
      onMaxRetriesExceeded: async (accountId, error) => {
        this.logger?.warn?.(`Authentication failed after refresh attempt for ${accountId}`, error);
      },
      onHandlerError: async (accountId, error, type) => {
        this.logger?.error?.(`Auth refresh handler failed (${type}) for ${accountId}`, error);
      }
    };
  }
  
  /**
   * Set the maximum number of retry attempts
   */
  public setMaxAttempts(attempts: number): void {
    this.maxAttempts = attempts;
  }

  /**
   * Update account data
   */
  public updateAccountData(accountId: string, data: Partial<Record<string, any>>): void {
    this.accountManager.updateAccountData(accountId, data);
  }

  /**
   * Make an API call with all features (caching, retry, hooks)
   */
  public async call(apiCallParams: Omit<ApiCallParams, 'accountId'> & { accountId?: string; abortSignal?: AbortSignal; onStream?: (chunk: string) => void }): Promise<any> {
    // Use 'default' as fallback if accountId is not provided
    // and use default baseUrl if not provided
    const params: ApiCallParams = {
      ...apiCallParams,
      accountId: apiCallParams.accountId || 'default',
      base: apiCallParams.base || this.baseUrl,
      method: normalizeHttpMethod(apiCallParams.method),
    };

    if (params.useAuth !== false && this.authProvider.getAuthCacheKey) {
      params.authCacheKey = await this.authProvider.getAuthCacheKey(params.accountId);
    }

    // If using ApiKeyAuthProvider with queryParamName, add API key to queryParams
    if (
      this.authProvider instanceof ApiKeyAuthProvider &&
      (this.authProvider as any).queryParamName
    ) {
      const queryParamName = (this.authProvider as any).queryParamName;
      const apiKey = (this.authProvider as any).apiKey;
      const urlParams = toUrlSearchParams(params.queryParams);
      urlParams.set(queryParamName, apiKey);
      params.queryParams = urlParams;
    }

    this.logger?.debug?.('API call', this.provider, params.accountId, params.method, params.route);
    
    const method = params.method;
    const isIdempotentRead = method === 'GET' || method === 'HEAD';
    const canCache = isIdempotentRead && !params.onStream;

    if (canCache) {
      const cachedData = this.cacheManager.getFromCache(params);
      if (cachedData !== undefined) return cachedData;
    }

    const execute = async () => {
      const result = await this.makeRequestWithRetry(params);
      if (canCache) {
        this.cacheManager.saveToCache(params, result);
      }
      return result;
    };

    const shouldDedupe =
      isIdempotentRead &&
      params.dedupe !== false &&
      !params.onStream &&
      !params.abortSignal;

    if (!shouldDedupe) {
      return execute();
    }

    const requestKey = this.cacheManager.getRequestKey(params);
    const existingRequest = this.inFlightRequests.get(requestKey);
    if (existingRequest) {
      return existingRequest;
    }

    const requestPromise = execute();
    this.inFlightRequests.set(requestKey, requestPromise);

    try {
      return await requestPromise;
    } finally {
      if (this.inFlightRequests.get(requestKey) === requestPromise) {
        this.inFlightRequests.delete(requestKey);
      }
    }
  }

  /**
   * Legacy method for backward compatibility
   * @deprecated Use call() instead
   */
  public async makeApiCall(apiCallParams: Omit<ApiCallParams, 'accountId'> & { accountId?: string; abortSignal?: AbortSignal; onStream?: (chunk: string) => void }): Promise<any> {
    return this.call(apiCallParams);
  }

  /**
   * Make a request with retry capability
   */
  private async makeRequestWithRetry(apiCallParams: ApiCallParams): Promise<any> {
    const { accountId, abortSignal } = apiCallParams;
    let attempts = 0;
    const statusRetries: Record<StatusCode, number> = {};
    let currentParams = { ...apiCallParams };
    // If using ApiKeyAuthProvider with queryParamName, add API key to queryParams
    if (
      this.authProvider instanceof ApiKeyAuthProvider &&
      (this.authProvider as any).queryParamName
    ) {
      const queryParamName = (this.authProvider as any).queryParamName;
      const apiKey = (this.authProvider as any).apiKey;
      const urlParams = toUrlSearchParams(currentParams.queryParams);
      urlParams.set(queryParamName, apiKey);
      currentParams.queryParams = urlParams;
    }
    // Main retry loop
    while (attempts < this.maxAttempts) {
      if (abortSignal?.aborted) {
        throw new Error('Request aborted');
      }
      attempts++;
      
      try {
        // Get authentication headers if needed
        const authHeaders: Record<string, string> = apiCallParams.useAuth !== false
          ? await this.authProvider.getAuthHeaders(accountId)
          : {};
        // Merge auth headers into params.headers
        currentParams.headers = {
          ...(currentParams.headers || {}),
          ...authHeaders,
        };
        
        // Verify we have authentication if required
        if (
          apiCallParams.useAuth !== false &&
          Object.keys(authHeaders).length === 0 &&
          !(
            this.authProvider instanceof ApiKeyAuthProvider &&
            (this.authProvider as any).queryParamName
          )
        ) {
          throw new Error(`${this.provider} credentials not found for account ID ${accountId}`);
        }
        
        // Make the actual API call
        const response = await this.httpClient.makeRequest(currentParams, {});
        
        // Success - update account status and return result
        this.accountManager.setLastRequestFailed(accountId, false);
        return response;
      } 
      catch (error: any) {
        const status = error?.status;
        
        // If no hook exists for this error, or we shouldn't retry, throw
        if (!this.hookManager.shouldRetry(status)) {
          throw error;
        }
        
        // Track retries for this status code
        statusRetries[status] = (statusRetries[status] || 0) + 1;
        const activeHook = this.hookManager.getHook(status);
        const maxRetries = activeHook?.maxRetries ?? this.retryManager.getDefaultMaxRetries();
        
        // Check if we've exceeded retries for this status
        if (statusRetries[status] > maxRetries) {
          await this.hookManager.handleRetryFailure(accountId, status, error);
          this.accountManager.setLastRequestFailed(accountId, true);
          throw error;
        }
        
        // Process the hook to get updated params
        try {
          const hookResult = await this.hookManager.processHook(accountId, status, error);
          if (hookResult) {
            currentParams = { ...currentParams, ...hookResult };
          }
        } 
        catch (hookError) {
          this.accountManager.setLastRequestFailed(accountId, true);
          throw hookError;
        }
        
        // Wait before retrying if needed
        if (activeHook?.useRetryDelay) {
          await this.retryManager.calculateAndDelay({
            attempt: statusRetries[status],
            response: error.response,
            hook: activeHook,
          });
        }
      }
    }
    
    // If we've reached here, we've exceeded our maximum attempts
    this.accountManager.setLastRequestFailed(accountId, true);
    throw new Error(`Exceeded maximum attempts (${this.maxAttempts}) for API call to ${accountId}`);
  }

  /**
   * Set the cache time in milliseconds
   */
  public setCacheTime(milliseconds: number): void {
    this.cacheManager.setCacheTime(milliseconds);
  }

  /**
   * Clear the cache
   */
  public clearCache(): void {
    this.cacheManager.clearCache();
  }
}

export * from './types';
export * from './FetchError';
export * from './components';

export { ApiService };
export default ApiService;
