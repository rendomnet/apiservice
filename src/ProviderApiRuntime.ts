import type { AuthProvider } from './types';
import type {
  ProviderAccount,
  ProviderAccountReference,
  ProviderApiErrorEvent,
  ProviderApiRequestSummary,
  ProviderApiRuntimeOptions,
  ProviderOpenLinkRequest,
} from './providerTypes';
import {
  ProviderApiError,
  ProviderApiErrorCode,
  ProviderApiErrorPhase,
} from './ProviderApiError';

interface NormalizeErrorContext extends ProviderAccountReference {
  phase: ProviderApiErrorPhase;
  request?: ProviderApiRequestSummary;
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
]);

const TIMEOUT_ERROR_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT']);
const INVALID_CREDENTIAL_CODES = new Set([
  'invalid_client',
  'invalid_grant',
  'invalid_token',
]);

function getStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const status = (error as { status?: unknown }).status;
  if (typeof status === 'number') return status;
  const responseStatus = (error as { response?: { status?: unknown } }).response?.status;
  return typeof responseStatus === 'number' ? responseStatus : undefined;
}

function getErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const directCode = (error as { code?: unknown }).code;
  if (typeof directCode === 'string') return directCode;
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return '';
  const dataCode = (data as { code?: unknown; error?: unknown }).code
    ?? (data as { error?: unknown }).error;
  return typeof dataCode === 'string' ? dataCode : '';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'An unknown provider API error occurred';
}

function getErrorData(error: unknown): unknown {
  if (!error || typeof error !== 'object') return undefined;
  return (error as { data?: unknown }).data;
}

function isAbortError(error: unknown): boolean {
  const name = error && typeof error === 'object'
    ? (error as { name?: unknown }).name
    : undefined;
  return name === 'AbortError' || getErrorMessage(error).toLowerCase() === 'request aborted';
}

function isTimeoutError(error: unknown): boolean {
  const code = getErrorCode(error).toUpperCase();
  return TIMEOUT_ERROR_CODES.has(code)
    || getErrorMessage(error).toLowerCase().includes('timeout');
}

function isNetworkError(error: unknown): boolean {
  const code = getErrorCode(error).toUpperCase();
  const message = getErrorMessage(error).toLowerCase();
  return NETWORK_ERROR_CODES.has(code)
    || message.includes('network request failed')
    || message.includes('failed to fetch');
}

function isInvalidCredentialError(error: unknown): boolean {
  const code = getErrorCode(error).toLowerCase();
  const message = getErrorMessage(error).toLowerCase();
  return INVALID_CREDENTIAL_CODES.has(code)
    || message.includes('invalid_grant')
    || message.includes('invalid token')
    || message.includes('refresh token');
}

export class ProviderApiRuntime<
  TAccount extends ProviderAccount = ProviderAccount,
> {
  readonly options: ProviderApiRuntimeOptions<TAccount>;
  private readonly refreshPromises = new Map<string, Promise<Partial<TAccount>>>();
  private readonly emittedErrors = new WeakSet<ProviderApiError>();

  constructor(options: ProviderApiRuntimeOptions<TAccount>) {
    if (!options?.account?.get || !options.account.update) {
      throw new TypeError(
        '[ProviderApiRuntime] account.get and account.update are required',
      );
    }
    this.options = options;
  }

  createAuthProvider(provider: string): AuthProvider {
    return {
      getAuthHeaders: async (accountId?: string) => {
        const account = await this.getAccount(provider, accountId);
        const accessToken = account.access_token;
        if (typeof accessToken !== 'string' || accessToken.length === 0) {
          throw this.createError({
            code: 'CREDENTIALS_MISSING',
            message: `${provider} credentials not found for account ${accountId}`,
            provider,
            accountId,
            phase: 'account',
          });
        }
        return { Authorization: `Bearer ${accessToken}` };
      },
      getAuthCacheKey: async (accountId?: string) => {
        const resolvedAccountId = this.requireAccountId(provider, accountId);
        return `${provider}:${resolvedAccountId}`;
      },
    };
  }

  async getAccount(provider: string, accountId?: string): Promise<TAccount> {
    const resolvedAccountId = this.requireAccountId(provider, accountId);
    const reference = { provider, accountId: resolvedAccountId };
    const account = await this.options.account.get(reference);

    if (!account) {
      throw this.createError({
        code: 'ACCOUNT_NOT_FOUND',
        message: `${provider} account not found for ${resolvedAccountId}`,
        provider,
        accountId: resolvedAccountId,
        phase: 'account',
      });
    }

    const returnedAccountId = account.accountId ?? account.id;
    if (
      typeof returnedAccountId === 'string'
      && returnedAccountId !== resolvedAccountId
    ) {
      throw this.createError({
        code: 'ACCOUNT_NOT_FOUND',
        message: `Account adapter returned ${returnedAccountId} for ${resolvedAccountId}`,
        provider,
        accountId: resolvedAccountId,
        phase: 'account',
      });
    }

    if (
      typeof account.provider === 'string'
      && !this.matchesProvider(account.provider, provider)
    ) {
      throw this.createError({
        code: 'ACCOUNT_PROVIDER_MISMATCH',
        message: `Account ${resolvedAccountId} is not a ${provider} account`,
        provider,
        accountId: resolvedAccountId,
        phase: 'account',
      });
    }

    if (account.enabled === false) {
      throw this.createError({
        code: 'ACCOUNT_DISABLED',
        message: `${provider} account ${resolvedAccountId} is disabled`,
        provider,
        accountId: resolvedAccountId,
        phase: 'account',
      });
    }

    return account;
  }

  async refreshAccount(provider: string, accountId?: string): Promise<Partial<TAccount>> {
    const resolvedAccountId = this.requireAccountId(provider, accountId);
    const key = `${provider}:${resolvedAccountId}`;
    const existing = this.refreshPromises.get(key);
    if (existing) return existing;

    const refreshPromise = this.performRefresh(provider, resolvedAccountId);
    this.refreshPromises.set(key, refreshPromise);
    try {
      return await refreshPromise;
    } finally {
      if (this.refreshPromises.get(key) === refreshPromise) {
        this.refreshPromises.delete(key);
      }
    }
  }

  async openLink(request: ProviderOpenLinkRequest): Promise<void> {
    if (!this.options.openLink) {
      const error = this.createError({
        code: 'OPEN_LINK_UNAVAILABLE',
        message: `No openLink handler is configured for ${request.provider}`,
        provider: request.provider,
        accountId: request.accountId,
        phase: 'authorization',
      });
      await this.emitError(error);
      throw error;
    }

    try {
      await this.options.openLink(request);
    } catch (cause) {
      const error = this.createError({
        code: 'OAUTH_LINK_OPEN_FAILED',
        message: `Unable to open the ${request.provider} authorization link`,
        provider: request.provider,
        accountId: request.accountId,
        phase: 'authorization',
        cause,
      });
      await this.emitError(error);
      throw error;
    }
  }

  normalizeError(error: unknown, context: NormalizeErrorContext): ProviderApiError {
    if (error instanceof ProviderApiError) return error;

    const status = getStatus(error);
    const code = this.classifyError(error, context.phase, status);
    return this.createError({
      code,
      message: getErrorMessage(error),
      provider: context.provider,
      accountId: context.accountId,
      phase: context.phase,
      status,
      retryable: this.isRetryable(code),
      cause: error,
      data: getErrorData(error),
    });
  }

  async emitError(
    error: ProviderApiError,
    request?: ProviderApiRequestSummary,
  ): Promise<void> {
    if (this.emittedErrors.has(error)) return;
    this.emittedErrors.add(error);
    if (!this.options.onEvent) return;

    const eventError = new ProviderApiError({
      code: error.code,
      message: error.message,
      provider: error.provider,
      accountId: error.accountId,
      phase: error.phase,
      status: error.status,
      retryable: error.retryable,
    });
    const event: ProviderApiErrorEvent = {
      type: 'error',
      code: error.code,
      error: eventError,
      provider: error.provider,
      accountId: error.accountId,
      phase: error.phase,
      status: error.status,
      retryable: error.retryable,
      terminal: true,
      request,
      timestamp: (this.options.now?.() ?? new Date()).toISOString(),
    };

    try {
      await this.options.onEvent(event);
    } catch (eventError) {
      this.options.logger?.error?.(
        '[ProviderApiRuntime] onEvent handler failed',
        eventError,
      );
    }
  }

  private async performRefresh(
    provider: string,
    accountId: string,
  ): Promise<Partial<TAccount>> {
    const reference = { provider, accountId };
    if (!this.options.account.refresh) {
      const error = this.createError({
        code: 'REAUTHORIZATION_REQUIRED',
        message: `${provider} account ${accountId} must be reconnected`,
        provider,
        accountId,
        phase: 'refresh',
        status: 401,
      });
      await this.markForReauthorization(reference);
      await this.emitError(error);
      throw error;
    }

    try {
      const account = await this.getAccount(provider, accountId);
      const patch = await this.options.account.refresh(reference, account);
      if (!patch || typeof patch !== 'object') {
        throw new Error('Account refresh returned no account update');
      }
      if (
        typeof patch.access_token !== 'string'
        || patch.access_token.length === 0
      ) {
        throw new Error('Account refresh returned no access token');
      }
      await this.options.account.update(reference, patch, { reason: 'refresh' });
      return patch;
    } catch (cause) {
      const error = this.normalizeError(cause, {
        provider,
        accountId,
        phase: 'refresh',
      });
      if (error.code === 'REAUTHORIZATION_REQUIRED') {
        await this.markForReauthorization(reference);
      }
      await this.emitError(error);
      throw error;
    }
  }

  private async markForReauthorization(
    reference: ProviderAccountReference,
  ): Promise<void> {
    try {
      await this.options.account.update(
        reference,
        ({
          enabled: false,
          reauthorizationRequired: true,
        } as unknown) as Partial<TAccount>,
        { reason: 'reauthorization' },
      );
    } catch (error) {
      this.options.logger?.warn?.(
        '[ProviderApiRuntime] Failed to mark account for reauthorization',
        error,
      );
    }
  }

  private requireAccountId(provider: string, accountId?: string): string {
    if (typeof accountId !== 'string' || accountId.trim() === '') {
      throw this.createError({
        code: 'ACCOUNT_ID_REQUIRED',
        message: `Account ID is required for ${provider}`,
        provider,
        phase: 'account',
      });
    }
    return accountId;
  }

  private matchesProvider(accountProvider: string, requestedProvider: string): boolean {
    if (this.options.account.matchesProvider) {
      return this.options.account.matchesProvider(accountProvider, requestedProvider);
    }
    return accountProvider.toLowerCase() === requestedProvider.toLowerCase();
  }

  private classifyError(
    error: unknown,
    phase: ProviderApiErrorPhase,
    status?: number,
  ): ProviderApiErrorCode {
    if (phase === 'refresh') {
      if (status === 400 || status === 401 || status === 403 || isInvalidCredentialError(error)) {
        return 'REAUTHORIZATION_REQUIRED';
      }
      return 'TOKEN_REFRESH_FAILED';
    }
    if (isAbortError(error)) return 'REQUEST_ABORTED';
    if (isTimeoutError(error)) return 'CONNECTION_TIMEOUT';
    if (isNetworkError(error)) return 'NETWORK_ERROR';
    if (status === 401) return 'REAUTHORIZATION_REQUIRED';
    if (status === 403) return 'REQUEST_FORBIDDEN';
    if (status === 429) return 'RATE_LIMITED';
    if (typeof status === 'number') return 'REQUEST_FAILED';
    return 'UNKNOWN_ERROR';
  }

  private isRetryable(code: ProviderApiErrorCode): boolean {
    return code === 'CONNECTION_TIMEOUT'
      || code === 'NETWORK_ERROR'
      || code === 'RATE_LIMITED'
      || code === 'TOKEN_REFRESH_FAILED';
  }

  private createError(options: ConstructorParameters<typeof ProviderApiError>[0]): ProviderApiError {
    return new ProviderApiError(options);
  }
}

export { ProviderApiRuntime as SharedApiService };
