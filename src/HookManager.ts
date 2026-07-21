import { ApiServiceLogger, HookSettings, StatusCode, HookErrorType } from './types';

/**
 * Manages hooks for different status codes and their processing
 */
export class HookManager {
  private hooks: Record<StatusCode, HookSettings> = {};
  private hookPromises: Record<string, Promise<Record<string, any>>> = {};
  private logger?: ApiServiceLogger;

  public setLogger(logger?: ApiServiceLogger): void {
    this.logger = logger;
  }

  /**
   * Set hooks for different status codes
   */
  public setHooks(hooks: Record<StatusCode, HookSettings>): void {
    this.hooks = { ...this.hooks, ...hooks };
  }

  /**
   * Get a hook for a specific status code
   */
  public getHook(status: StatusCode): HookSettings | undefined {
    return this.hooks[status];
  }

  /**
   * Process a hook for a specific status code
   */
  public async processHook(
    accountId: string,
    status: StatusCode,
    error: any
  ): Promise<Record<string, any> | null> {
    const hook = this.hooks[status];
    if (!hook || !hook.handler) return null;
    
    const hookKey = `${accountId || 'default'}-${status}`;
    
    try {
      // Handle waiting for existing hook call if needed
      if (hook.preventConcurrentCalls) {
        const existingPromise = this.hookPromises[hookKey];
        if (existingPromise) {
          return await existingPromise;
        }

        const hookPromise = Promise.resolve(hook.handler(accountId, error.response))
          .then((result) => result || {});
        this.hookPromises[hookKey] = hookPromise;

        try {
          return await hookPromise;
        } finally {
          if (this.hookPromises[hookKey] === hookPromise) {
            delete this.hookPromises[hookKey];
          }
        }
      } 
      
      // Otherwise just call the hook directly
      return await hook.handler(accountId, error.response) || {};
    } 
    catch (hookError) {
      this.logger?.error?.(`Hook handler failed for status ${status}`, hookError);
      
      if (hook.onHandlerError) {
        const type = this.determineErrorType(hookError);
        await hook.onHandlerError(accountId, hookError, type);
      }
      
      throw hookError;
    }
  }

  /**
   * Handle a retry failure with the appropriate hook
   */
  public async handleRetryFailure(accountId: string, status: StatusCode, error: any): Promise<void> {
    const hook = this.hooks[status];
    if (hook?.onMaxRetriesExceeded) {
      await hook.onMaxRetriesExceeded(accountId, error);
    }
  }

  /**
   * Check if a hook exists and should retry for a given status
   */
  public shouldRetry(status: StatusCode): boolean {
    const hook = this.hooks[status];
    return !!hook && !!hook.shouldRetry;
  }

  /**
   * Determine the type of error from a hook handler
   */
  private determineErrorType(error: any): HookErrorType {
    // 1. Check for explicit network codes/errors first
    if (
      error?.code === 'ECONNREFUSED' || 
      error?.code === 'ETIMEDOUT' || 
      error?.code === 'ENOTFOUND' ||
      error?.name === 'AbortError'
    ) {
      return 'NETWORK_ERROR';
    }

    // 2. Check for explicit authentication status codes
    if (error?.status === 401 || error?.status === 403) {
      return 'INVALID_CREDENTIALS';
    }

    // 3. Check for standard OAuth/API error fields
    const errorData = error?.data || {};
    const errorCode = errorData.error || errorData.code || '';
    if (errorCode === 'invalid_grant' || errorCode === 'invalid_token' || errorCode === 'invalid_client') {
      return 'INVALID_CREDENTIALS';
    }

    // 4. Fallback to string matching as a safety net
    const errorString = String(error?.message || error || '').toLowerCase();
    
    if (
      errorString.includes('network') || 
      errorString.includes('fetch') || 
      errorString.includes('timeout')
    ) {
      return 'NETWORK_ERROR';
    }

    if (
      errorString.includes('refresh token') || 
      errorString.includes('invalid_grant') || 
      errorString.includes('incorrect') ||
      errorString.includes('invalid token')
    ) {
      return 'INVALID_CREDENTIALS';
    }

    return 'HANDLER_ERROR';
  }
}
