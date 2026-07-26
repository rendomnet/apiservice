import ApiService from './ApiService';
import type { HttpMethod } from './types';
import type {
  ProviderAccount,
  ProviderApiCallParams,
  ProviderApiClientOptions,
  ProviderApiOpenLinkOptions,
} from './providerTypes';
import type { ProviderApiRuntime } from './ProviderApiRuntime';

const HTTP_METHODS = new Set<HttpMethod>([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

function normalizeMethod(method: ProviderApiCallParams['method']): HttpMethod {
  const normalized = String(method).toUpperCase() as HttpMethod;
  if (!HTTP_METHODS.has(normalized)) {
    throw new TypeError(`[ProviderApi] Unsupported HTTP method: ${method}`);
  }
  return normalized;
}

export interface ProviderApiOptions<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApiClientOptions<TAccount> {
  provider: string;
}

export class ProviderApi<
  TAccount extends ProviderAccount = ProviderAccount,
> {
  readonly provider: string;
  readonly shared: ProviderApiRuntime<TAccount>;
  private readonly apiService: ApiService;

  constructor(options: ProviderApiOptions<TAccount>) {
    this.provider = options.provider;
    this.shared = options.shared;
    this.apiService = new ApiService();
    this.apiService.setup({
      provider: options.provider,
      authProvider: this.shared.createAuthProvider(options.provider),
      cacheTime: options.cacheTime
        ?? this.shared.options.defaults?.cacheTime
        ?? 0,
      baseUrl: options.baseUrl,
      httpClient: this.shared.options.httpClient,
      logger: this.shared.options.logger,
      hooks: {
        401: {
          shouldRetry: true,
          useRetryDelay: false,
          preventConcurrentCalls: true,
          maxRetries: 1,
          handler: async (accountId) => {
            await this.shared.refreshAccount(options.provider, accountId);
            return {};
          },
        },
      },
    });
    this.apiService.setMaxAttempts(
      options.maxAttempts
      ?? this.shared.options.defaults?.maxAttempts
      ?? 10,
    );
  }

  async call(params: ProviderApiCallParams): Promise<any> {
    const method = normalizeMethod(params.method);
    const request = {
      method,
      route: params.route.split('?')[0],
      base: params.base?.split('?')[0],
    };

    try {
      return await this.apiService.call({
        ...params,
        method,
      });
    } catch (cause) {
      const error = this.shared.normalizeError(cause, {
        provider: this.provider,
        accountId: params.accountId,
        phase: 'request',
        request,
      });
      await this.shared.emitError(error, request);
      throw error;
    }
  }

  async makeApiCall(params: ProviderApiCallParams): Promise<any> {
    return this.call(params);
  }

  setMaxAttempts(attempts: number): void {
    this.apiService.setMaxAttempts(attempts);
  }

  setCacheTime(milliseconds: number): void {
    this.apiService.setCacheTime(milliseconds);
  }

  clearCache(): void {
    this.apiService.clearCache();
  }

  updateAccountData(accountId: string, data: Partial<Record<string, any>>): void {
    this.apiService.updateAccountData(accountId, data);
  }

  async openLink(
    url: string,
    options: ProviderApiOpenLinkOptions = {},
  ): Promise<void> {
    await this.shared.openLink({
      provider: this.provider,
      accountId: options.accountId,
      url,
      reason: options.reason ?? 'connect',
    });
  }
}
