import type {
  ApiCallParams,
  ApiServiceLogger,
  HttpMethod,
} from './types';
import type { HttpClient } from './HttpClient';
import type {
  ProviderApiError,
  ProviderApiErrorCode,
  ProviderApiErrorPhase,
} from './ProviderApiError';

export interface ProviderAccount {
  accountId?: string;
  id?: string;
  provider?: string;
  access_token?: string;
  refresh_token?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface ProviderAccountReference {
  provider: string;
  accountId: string;
}

export interface ProviderAccountUpdateContext {
  reason: 'refresh' | 'reauthorization' | 'manual';
}

export interface ProviderAccountAdapter<
  TAccount extends ProviderAccount = ProviderAccount,
> {
  get(reference: ProviderAccountReference): Promise<TAccount | null | undefined> | TAccount | null | undefined;
  update(
    reference: ProviderAccountReference,
    patch: Partial<TAccount>,
    context: ProviderAccountUpdateContext,
  ): Promise<void> | void;
  refresh?(
    reference: ProviderAccountReference,
    account: TAccount,
  ): Promise<Partial<TAccount>> | Partial<TAccount>;
  matchesProvider?(accountProvider: string, requestedProvider: string): boolean;
}

export interface ProviderOpenLinkRequest {
  provider: string;
  accountId?: string;
  url: string;
  reason: 'connect' | 'reconnect';
}

export interface ProviderApiRequestSummary {
  method: HttpMethod;
  route: string;
  base?: string;
}

export interface ProviderApiErrorEvent {
  type: 'error';
  code: ProviderApiErrorCode;
  error: ProviderApiError;
  provider: string;
  accountId?: string;
  phase: ProviderApiErrorPhase;
  status?: number;
  retryable: boolean;
  terminal: true;
  request?: ProviderApiRequestSummary;
  timestamp: string;
}

export type ProviderApiEvent = ProviderApiErrorEvent;

export interface ProviderApiRuntimeDefaults {
  cacheTime?: number;
  maxAttempts?: number;
}

export interface ProviderApiRuntimeOptions<
  TAccount extends ProviderAccount = ProviderAccount,
> {
  account: ProviderAccountAdapter<TAccount>;
  httpClient?: HttpClient;
  openLink?: (request: ProviderOpenLinkRequest) => Promise<void> | void;
  onEvent?: (event: ProviderApiEvent) => Promise<void> | void;
  logger?: ApiServiceLogger;
  now?: () => Date;
  defaults?: ProviderApiRuntimeDefaults;
}

export interface ProviderApiClientOptions<
  TAccount extends ProviderAccount = ProviderAccount,
> {
  shared: import('./ProviderApiRuntime').ProviderApiRuntime<TAccount>;
  cacheTime?: number;
  baseUrl?: string;
  maxAttempts?: number;
}

export type ProviderApiCallParams = Omit<
  ApiCallParams,
  'accountId' | 'method'
> & {
  accountId: string;
  method: HttpMethod | Lowercase<HttpMethod>;
};

export interface ProviderApiOpenLinkOptions {
  accountId?: string;
  reason?: 'connect' | 'reconnect';
}
