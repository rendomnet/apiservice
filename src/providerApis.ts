import { ProviderApi } from './ProviderApi';
import type {
  ProviderAccount,
  ProviderApiClientOptions,
} from './providerTypes';

export class GoogleApi<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApi<TAccount> {
  constructor(options: ProviderApiClientOptions<TAccount>) {
    super({ ...options, provider: 'google' });
  }
}

export class MicrosoftApi<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApi<TAccount> {
  constructor(options: ProviderApiClientOptions<TAccount>) {
    super({ ...options, provider: 'microsoft' });
  }
}

export class TodoistApi<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApi<TAccount> {
  constructor(options: ProviderApiClientOptions<TAccount>) {
    super({ ...options, provider: 'todoist' });
  }
}

export class TickTickApi<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApi<TAccount> {
  constructor(options: ProviderApiClientOptions<TAccount>) {
    super({ ...options, provider: 'ticktick' });
  }
}
