# Provider Account System

This document is the source of truth for agents and developers working with
provider accounts in `@rendomnet/apiservice`.

## Architecture

The provider account layer is additive. The original `ApiService`,
authentication providers, hooks, and `call()` contract remain supported.

Use one `ProviderApiRuntime` per app composition root:

```ts
import {
  GoogleApi,
  MicrosoftApi,
  ProviderApiRuntime,
} from '@rendomnet/apiservice';

const shared = new ProviderApiRuntime({
  account: {
    get: ({ accountId }) => accountStore.get(accountId),
    update: ({ accountId }, patch) => accountStore.update(accountId, patch),
    refresh: async ({ provider, accountId }, account) => {
      return oauthBackend.refresh(provider, accountId, account.refresh_token);
    },
  },
  httpClient,
  openLink: ({ url }) => appOpenUrl(url),
  onEvent: handleProviderApiEvent,
});

export const googleApi = new GoogleApi({ shared });
export const microsoftApi = new MicrosoftApi({ shared });
```

`SharedApiService` is an exported alias of `ProviderApiRuntime`. Prefer the
canonical `ProviderApiRuntime` name in new library documentation.

## Responsibility boundaries

`ProviderApiRuntime` owns shared infrastructure:

- exact account lookup by `{ provider, accountId }`
- enabled/provider/credential validation
- refresh de-duplication across all clients using the runtime
- persistence of refresh patches
- opening app-provided authorization links
- normalized terminal error events

Provider clients (`GoogleApi`, `MicrosoftApi`, `TodoistApi`, and `TickTickApi`)
own only provider identity and authenticated transport. They do not know about
tasks, calendars, mail, contacts, or any other product domain.

The consuming app owns:

- its account store and provider aliases
- OAuth backend calls and refresh policy
- domain-specific base URLs and request facades
- navigation, toasts, dialogs, analytics, and logging policy
- deciding whether a particular event should be visible to the user

Do not import an app store, router, UI component, or domain API into this
library.

## Account adapter contract

`account.get` must return the account requested by the exact `accountId`.
The runtime rejects an object whose `accountId` or `id` identifies another
account. It also rejects disabled accounts and provider mismatches.

If an app stores legacy provider names, define `matchesProvider`:

```ts
account: {
  get,
  update,
  matchesProvider: (stored, requested) =>
    normalizeProviderId(stored) === normalizeProviderId(requested),
}
```

`account.refresh` returns a patch; it must not replace an unrelated account.
The runtime persists that patch through `account.update` with
`reason: 'refresh'`. Concurrent refreshes for the same provider/account pair
share one promise.

When no refresh callback exists, a 401 becomes
`REAUTHORIZATION_REQUIRED`. The runtime asks the adapter to persist
`enabled: false` and `reauthorizationRequired: true` with
`reason: 'reauthorization'`.

## Event contract

`onEvent` is observational. Requests still reject with `ProviderApiError`.
Throwing from `onEvent` never changes the request result.

Every error event includes:

- a stable `code`
- an event-safe normalized `ProviderApiError` object
- provider and account context
- the lifecycle phase (`account`, `request`, `refresh`, or `authorization`)
- HTTP status when available
- `retryable` and `terminal` flags
- a safe request summary containing only method/base/route
- an ISO timestamp

Stable error codes:

| Code | Meaning |
| --- | --- |
| `ACCOUNT_ID_REQUIRED` | A provider request omitted its exact account ID. |
| `ACCOUNT_NOT_FOUND` | The adapter did not return the requested account. |
| `ACCOUNT_DISABLED` | The requested account is disabled. |
| `ACCOUNT_PROVIDER_MISMATCH` | The account belongs to another provider. |
| `CREDENTIALS_MISSING` | No bearer access token is available. |
| `TOKEN_REFRESH_FAILED` | A refresh failed for a potentially transient reason. |
| `REAUTHORIZATION_REQUIRED` | The account must complete OAuth again. |
| `OPEN_LINK_UNAVAILABLE` | The app did not inject an URL opener. |
| `OAUTH_LINK_OPEN_FAILED` | The app's URL opener failed. |
| `REQUEST_ABORTED` | The caller cancelled the request. |
| `CONNECTION_TIMEOUT` | The transport timed out. |
| `NETWORK_ERROR` | The transport could not reach the provider. |
| `RATE_LIMITED` | The provider returned HTTP 429. |
| `REQUEST_FORBIDDEN` | The provider returned HTTP 403. |
| `REQUEST_FAILED` | The provider returned another HTTP failure. |
| `UNKNOWN_ERROR` | No more specific classification applies. |

Events intentionally exclude headers, tokens, request bodies, and query
parameters. The event error copy also excludes the raw transport `cause` and
response `data`; callers still receive those on the rejected
`ProviderApiError`. Keep this invariant when extending the event schema.

Typical UI policy:

```ts
function handleProviderApiEvent(event: ProviderApiEvent) {
  if (
    event.code === 'REAUTHORIZATION_REQUIRED' ||
    event.code === 'ACCOUNT_DISABLED'
  ) {
    showReconnectToast(event.provider, event.accountId);
  }

  if (event.code === 'NETWORK_ERROR') {
    // Usually keep transient connectivity failures quiet.
    return;
  }
}
```

Emit only terminal failures from the provider layer. Do not emit once for the
failed request, again for refresh, and again for the final throw. The runtime
de-duplicates the same normalized error object.

## Adding a provider

For another bearer-token provider, add a small class that fixes only the
provider ID:

```ts
export class ExampleApi<
  TAccount extends ProviderAccount = ProviderAccount,
> extends ProviderApi<TAccount> {
  constructor(options: ProviderApiClientOptions<TAccount>) {
    super({ ...options, provider: 'example' });
  }
}
```

Do not add provider task/calendar behavior to that class. Put domain request
defaults in the consuming app or a separate domain package.

Add focused tests for account isolation, refresh persistence, concurrent
refreshes, terminal event classification, and unchanged legacy exports.

## Backward compatibility

Existing code continues to use:

```ts
import ApiService, { TokenAuthProvider } from '@rendomnet/apiservice';

const api = new ApiService();
api.setup({ provider, authProvider, cacheTime: 0 });
await api.call({ accountId, method: 'GET', route });
```

Migration is opt-in. Do not change the fallback `"default"` account behavior,
`setup()`, `makeApiCall()`, legacy refresh support, or existing authentication
providers as part of provider-runtime work.
