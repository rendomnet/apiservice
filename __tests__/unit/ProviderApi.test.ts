import ApiService, {
  GoogleApi,
  MicrosoftApi,
  ProviderApiError,
  ProviderApiRuntime,
  SharedApiService,
  TickTickApi,
  TodoistApi,
  type ProviderAccount,
  type ProviderApiEvent,
} from '../../src';

type TestAccount = ProviderAccount & {
  accountId: string;
  provider: string;
  access_token: string;
};

function createAccountRuntime(options: {
  accounts?: Record<string, TestAccount>;
  makeRequest?: jest.Mock;
  refresh?: jest.Mock;
  onEvent?: (event: ProviderApiEvent) => Promise<void> | void;
  openLink?: jest.Mock;
}) {
  const accounts = options.accounts ?? {
    googleAccount: {
      accountId: 'googleAccount',
      provider: 'google',
      access_token: 'google-token',
      refresh_token: 'google-refresh',
      enabled: true,
    },
  };
  const update = jest.fn(async ({ accountId }, patch) => {
    accounts[accountId] = {
      ...accounts[accountId],
      ...patch,
    };
  });
  const get = jest.fn(async ({ accountId }) => accounts[accountId]);
  const httpClient = {
    makeRequest: options.makeRequest ?? jest.fn().mockResolvedValue({ ok: true }),
    setLogger: jest.fn(),
  };

  const runtime = new ProviderApiRuntime<TestAccount>({
    account: {
      get,
      update,
      ...(options.refresh && { refresh: options.refresh }),
    },
    httpClient: httpClient as any,
    onEvent: options.onEvent,
    openLink: options.openLink,
    now: () => new Date('2026-07-26T12:00:00.000Z'),
  });

  return { runtime, accounts, get, update, httpClient };
}

describe('Provider API runtime', () => {
  it('keeps the original ApiService default and named exports compatible', () => {
    expect(new ApiService()).toBeInstanceOf(ApiService);
    expect(SharedApiService).toBe(ProviderApiRuntime);
  });

  it('loads the exact account and sends its bearer token', async () => {
    const { runtime, get, httpClient } = createAccountRuntime({});
    const api = new GoogleApi({ shared: runtime });

    await api.call({
      accountId: 'googleAccount',
      base: 'https://www.googleapis.com/',
      route: 'calendar/v3/users/me/calendarList',
      method: 'get',
    });

    expect(api.provider).toBe('google');
    expect(get).toHaveBeenCalledWith({
      provider: 'google',
      accountId: 'googleAccount',
    });
    expect(httpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'googleAccount',
        method: 'GET',
        headers: expect.objectContaining({
          Authorization: 'Bearer google-token',
        }),
      }),
      {},
    );
  });

  it('refreshes once, persists the patch, and retries with the new token', async () => {
    const makeRequest = jest.fn()
      .mockRejectedValueOnce({ status: 401, response: { status: 401 } })
      .mockResolvedValueOnce({ ok: true });
    const refresh = jest.fn().mockResolvedValue({
      access_token: 'fresh-google-token',
    });
    const { runtime, update, httpClient } = createAccountRuntime({
      makeRequest,
      refresh,
    });
    const api = new GoogleApi({ shared: runtime });

    await expect(api.call({
      accountId: 'googleAccount',
      route: 'tasks/v1/users/@me/lists',
      method: 'GET',
    })).resolves.toEqual({ ok: true });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      { provider: 'google', accountId: 'googleAccount' },
      { access_token: 'fresh-google-token' },
      { reason: 'refresh' },
    );
    expect(httpClient.makeRequest).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer fresh-google-token',
        }),
      }),
      {},
    );
  });

  it('deduplicates refreshes across provider API instances', async () => {
    let releaseRefresh!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const refresh = jest.fn(async () => {
      await gate;
      return { access_token: 'fresh-google-token' };
    });
    const { runtime } = createAccountRuntime({ refresh });
    const firstApi = new GoogleApi({ shared: runtime });
    const secondApi = new GoogleApi({ shared: runtime });

    const first = firstApi.shared.refreshAccount('google', 'googleAccount');
    const second = secondApi.shared.refreshAccount('google', 'googleAccount');
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    releaseRefresh();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { access_token: 'fresh-google-token' },
      { access_token: 'fresh-google-token' },
    ]);
  });

  it('emits one terminal reauthorization event and disables an unrefreshable account', async () => {
    const events: ProviderApiEvent[] = [];
    const makeRequest = jest.fn()
      .mockRejectedValue({ status: 401, response: { status: 401 } });
    const { runtime, update } = createAccountRuntime({
      makeRequest,
      onEvent: (event) => {
        events.push(event);
      },
    });
    const api = new GoogleApi({ shared: runtime });

    await expect(api.call({
      accountId: 'googleAccount',
      route: 'protected',
      method: 'GET',
    })).rejects.toMatchObject({
      code: 'REAUTHORIZATION_REQUIRED',
      provider: 'google',
      accountId: 'googleAccount',
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'REAUTHORIZATION_REQUIRED',
      phase: 'refresh',
      terminal: true,
      timestamp: '2026-07-26T12:00:00.000Z',
    });
    expect(events[0].error).toBeInstanceOf(ProviderApiError);
    expect(update).toHaveBeenCalledWith(
      { provider: 'google', accountId: 'googleAccount' },
      { enabled: false, reauthorizationRequired: true },
      { reason: 'reauthorization' },
    );
  });

  it('classifies terminal request errors and isolates failures in onEvent', async () => {
    const onEvent = jest.fn().mockRejectedValue(new Error('toast failed'));
    const makeRequest = jest.fn().mockRejectedValue(
      Object.assign(new Error('Network request failed'), { code: 'ENETUNREACH' }),
    );
    const { runtime } = createAccountRuntime({ makeRequest, onEvent });
    const api = new GoogleApi({ shared: runtime });

    await expect(api.call({
      accountId: 'googleAccount',
      route: 'profile',
      method: 'GET',
    })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      retryable: true,
    });

    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps credentials and raw transport errors out of events', async () => {
    const events: ProviderApiEvent[] = [];
    const transportError = Object.assign(new Error('Request failed'), {
      status: 500,
      data: { access_token: 'secret-token' },
      request: { headers: { Authorization: 'Bearer secret-token' } },
    });
    const { runtime } = createAccountRuntime({
      makeRequest: jest.fn().mockRejectedValue(transportError),
      onEvent: (event) => {
        events.push(event);
      },
    });
    const api = new GoogleApi({ shared: runtime });

    await expect(api.call({
      accountId: 'googleAccount',
      base: 'https://example.com/?access_token=secret-token',
      route: 'profile?access_token=secret-token',
      method: 'GET',
    })).rejects.toMatchObject({ cause: transportError });

    expect(events).toHaveLength(1);
    expect(events[0].error.cause).toBeUndefined();
    expect(events[0].error.data).toBeUndefined();
    expect(events[0].request).toEqual({
      method: 'GET',
      base: 'https://example.com/',
      route: 'profile',
    });
  });

  it('supports app-specific provider aliases without owning them', async () => {
    const accounts = {
      googleAccount: {
        accountId: 'googleAccount',
        provider: 'google-calendar',
        access_token: 'google-token',
      },
    };
    const runtime = new ProviderApiRuntime<TestAccount>({
      account: {
        get: ({ accountId }) => accounts[accountId as keyof typeof accounts],
        update: jest.fn(),
        matchesProvider: (stored, requested) => (
          stored === 'google-calendar' && requested === 'google'
        ),
      },
      httpClient: {
        makeRequest: jest.fn().mockResolvedValue({ ok: true }),
      } as any,
    });

    await expect(new GoogleApi({ shared: runtime }).call({
      accountId: 'googleAccount',
      route: 'profile',
      method: 'GET',
    })).resolves.toEqual({ ok: true });
  });

  it.each([
    {
      name: 'missing',
      account: undefined,
      code: 'ACCOUNT_NOT_FOUND',
    },
    {
      name: 'disabled',
      account: {
        accountId: 'googleAccount',
        provider: 'google',
        access_token: 'token',
        enabled: false,
      },
      code: 'ACCOUNT_DISABLED',
    },
    {
      name: 'owned by another provider',
      account: {
        accountId: 'googleAccount',
        provider: 'microsoft',
        access_token: 'token',
      },
      code: 'ACCOUNT_PROVIDER_MISMATCH',
    },
  ])('rejects an account that is $name', async ({ account, code }) => {
    const events: ProviderApiEvent[] = [];
    const runtime = new ProviderApiRuntime({
      account: {
        get: () => account,
        update: jest.fn(),
      },
      httpClient: {
        makeRequest: jest.fn(),
      } as any,
      onEvent: (event) => {
        events.push(event);
      },
    });

    await expect(new GoogleApi({ shared: runtime }).call({
      accountId: 'googleAccount',
      route: 'profile',
      method: 'GET',
    })).rejects.toMatchObject({ code });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ code, phase: 'account' });
  });

  it('opens provider links through the app boundary and reports failures', async () => {
    const events: ProviderApiEvent[] = [];
    const openLink = jest.fn().mockRejectedValue(new Error('browser unavailable'));
    const { runtime } = createAccountRuntime({
      openLink,
      onEvent: (event) => {
        events.push(event);
      },
    });
    const api = new GoogleApi({ shared: runtime });

    await expect(api.openLink('https://accounts.google.com/o/oauth2/auth', {
      accountId: 'googleAccount',
      reason: 'reconnect',
    })).rejects.toMatchObject({ code: 'OAUTH_LINK_OPEN_FAILED' });

    expect(openLink).toHaveBeenCalledWith({
      provider: 'google',
      accountId: 'googleAccount',
      url: 'https://accounts.google.com/o/oauth2/auth',
      reason: 'reconnect',
    });
    expect(events).toHaveLength(1);
  });

  it('provides domain-neutral clients for every supported provider', () => {
    const { runtime } = createAccountRuntime({});

    expect(new GoogleApi({ shared: runtime }).provider).toBe('google');
    expect(new MicrosoftApi({ shared: runtime }).provider).toBe('microsoft');
    expect(new TodoistApi({ shared: runtime }).provider).toBe('todoist');
    expect(new TickTickApi({ shared: runtime }).provider).toBe('ticktick');
  });
});
