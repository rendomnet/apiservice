import ApiService from '../../src/index';
import { TokenAuthProvider } from '../../src/TokenAuthProvider';
import { ApiKeyAuthProvider } from '../../src/ApiKeyAuthProvider';
import { BasicAuthProvider } from '../../src/BasicAuthProvider';

const mockHttpClient = {
  makeRequest: jest.fn(),
};
const mockCacheManager = {
  getFromCache: jest.fn(),
  saveToCache: jest.fn(),
  getRequestKey: jest.fn((params) => JSON.stringify({
    accountId: params.accountId,
    method: params.method,
    route: params.route,
  })),
  setCacheTime: jest.fn(),
  clearCache: jest.fn(),
};
const mockRetryManager = {
  getDefaultMaxRetries: jest.fn().mockReturnValue(1),
  calculateAndDelay: jest.fn(),
  setCacheTime: jest.fn(),
};
const mockHookManager = {
  setHooks: jest.fn(),
  shouldRetry: jest.fn().mockReturnValue(false),
  getHook: jest.fn(),
  processHook: jest.fn(),
  handleRetryFailure: jest.fn(),
};
const mockAccountManager = {
  setLastRequestFailed: jest.fn(),
  updateAccountData: jest.fn(),
};

function setupApiServiceWithProvider(authProvider: any) {
  const api = new ApiService();
  api['httpClient'] = mockHttpClient as any;
  api['cacheManager'] = mockCacheManager as any;
  api['retryManager'] = mockRetryManager as any;
  api['hookManager'] = mockHookManager as any;
  api['accountManager'] = mockAccountManager as any;
  api.setup({ provider: 'test', authProvider, cacheTime: 0 });
  return api;
}

describe('ApiService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCacheManager.getFromCache.mockReturnValue(undefined);
  });

  it('fails with a descriptive error when method is missing at runtime', async () => {
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    const api = setupApiServiceWithProvider(provider);

    await expect(api.call({ route: '/missing-method' } as any))
      .rejects.toThrow('[ApiService] HTTP method is required');
    expect(mockHttpClient.makeRequest).not.toHaveBeenCalled();
  });

  it('fails with a descriptive error when method is unsupported', async () => {
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    const api = setupApiServiceWithProvider(provider);

    await expect(api.call({ method: 'FETCH', route: '/unsupported-method' } as any))
      .rejects.toThrow('[ApiService] Unsupported HTTP method: FETCH');
    expect(mockHttpClient.makeRequest).not.toHaveBeenCalled();
  });

  it('normalizes runtime method casing before dispatching the request', async () => {
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    mockHttpClient.makeRequest.mockResolvedValue({ ok: true });
    const api = setupApiServiceWithProvider(provider);

    await api.call({ method: 'get', route: '/normalized-method' } as any);

    expect(mockHttpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET' }),
      {},
    );
  });

  it('calls API with TokenAuthProvider', async () => {
    const tokenService = {
      get: jest.fn().mockResolvedValue({ access_token: 'tok', refresh_token: 'r', accountId: 'id', provider: 'p' }),
      set: jest.fn(),
      refresh: jest.fn(),
    };
    const provider = new TokenAuthProvider(tokenService);
    mockHttpClient.makeRequest.mockResolvedValue({ ok: true });
    const api = setupApiServiceWithProvider(provider);
    await api.call({ method: 'GET', route: '/foo', accountId: 'id' });
    expect(mockHttpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }),
      {}
    );
  });

  it('calls API with ApiKeyAuthProvider (header)', async () => {
    const provider = new ApiKeyAuthProvider({ apiKey: 'key', headerName: 'x-api-key' });
    mockHttpClient.makeRequest.mockResolvedValue({ ok: true });
    const api = setupApiServiceWithProvider(provider);
    await api.call({ method: 'GET', route: '/foo' });
    expect(mockHttpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.objectContaining({ 'x-api-key': 'key' }) }),
      {}
    );
  });

  it('calls API with ApiKeyAuthProvider (query param)', async () => {
    const provider = new ApiKeyAuthProvider({ apiKey: 'key', queryParamName: 'api_key' });
    mockHttpClient.makeRequest.mockResolvedValue({ ok: true });
    const api = setupApiServiceWithProvider(provider);
    await api.call({ method: 'GET', route: '/foo', queryParams: new URLSearchParams('a=1') });
    expect(mockHttpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ queryParams: expect.any(URLSearchParams) }),
      {}
    );
    const params = mockHttpClient.makeRequest.mock.calls[0][0];
    expect(params.queryParams.get('api_key')).toBe('key');
    expect(params.queryParams.get('a')).toBe('1');
  });

  it('calls API with BasicAuthProvider', async () => {
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    mockHttpClient.makeRequest.mockResolvedValue({ ok: true });
    const api = setupApiServiceWithProvider(provider);
    await api.call({ method: 'GET', route: '/foo' });
    expect(mockHttpClient.makeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Basic /) }) }),
      {}
    );
  });

  it('triggers refresh on 401 with TokenAuthProvider', async () => {
    const tokenService = {
      get: jest.fn().mockResolvedValue({ access_token: 'tok', refresh_token: 'r', accountId: 'id', provider: 'p' }),
      set: jest.fn(),
      refresh: jest.fn().mockResolvedValue({ access_token: 'newtok', refresh_token: 'newr' }),
    };
    const provider = new TokenAuthProvider(tokenService);
    // Simulate 401 error and hook
    mockHttpClient.makeRequest.mockRejectedValueOnce({ status: 401, response: {} });
    mockHttpClient.makeRequest.mockResolvedValueOnce({ ok: true });
    mockHookManager.shouldRetry.mockReturnValue(true);
    mockHookManager.getHook.mockReturnValue({
      shouldRetry: true,
      useRetryDelay: false,
      maxRetries: 1,
      handler: async () => ({}),
    });
    mockHookManager.processHook.mockResolvedValue({});
    const api = setupApiServiceWithProvider(provider);
    await api.call({ method: 'GET', route: '/foo', accountId: 'id' });
    expect(tokenService.get).toHaveBeenCalled();
    expect(mockHttpClient.makeRequest).toHaveBeenCalledTimes(2);
  });

  it('automatically retrieves and uses refresh token on 401', async () => {
    const tokenService = {
      get: jest.fn()
        .mockResolvedValueOnce({ access_token: 'stale_token', refresh_token: 'my_refresh_token', accountId: 'id', provider: 'p' })
        .mockResolvedValueOnce({ access_token: 'stale_token', refresh_token: 'my_refresh_token', accountId: 'id', provider: 'p' })
        .mockResolvedValueOnce({ access_token: 'fresh_token', refresh_token: 'new_refresh_token', accountId: 'id', provider: 'p' }),
      set: jest.fn(),
      refresh: jest.fn().mockResolvedValue({ access_token: 'fresh_token', refresh_token: 'new_refresh_token' }),
    };
    const provider = new TokenAuthProvider(tokenService);

    mockHttpClient.makeRequest
      .mockRejectedValueOnce({ status: 401, response: {} })
      .mockResolvedValueOnce({ ok: true });

    const api = new ApiService();
    api['httpClient'] = mockHttpClient as any;
    api['cacheManager'] = mockCacheManager as any;
    api['retryManager'] = mockRetryManager as any;
    api['accountManager'] = mockAccountManager as any;
    api.setup({ provider: 'test', authProvider: provider, cacheTime: 0 });

    await api.call({ method: 'GET', route: '/protected', accountId: 'id' });

    // Verify that the refresh flow was triggered
    expect(tokenService.refresh).toHaveBeenCalledWith('my_refresh_token', 'id');
    expect(tokenService.set).toHaveBeenCalledWith({ access_token: 'fresh_token', refresh_token: 'new_refresh_token' }, 'id');

    // Verify the API call was retried with the new token
    expect(mockHttpClient.makeRequest).toHaveBeenCalledTimes(2);
    expect(mockHttpClient.makeRequest).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer fresh_token' }) }),
      {}
    );
  });

  it('propagates 401 error when refresh token is not available', async () => {
    const tokenService = {
      get: jest.fn().mockResolvedValue({ access_token: 'stale_token', accountId: 'id', provider: 'p' }), // No refresh_token
      set: jest.fn(),
      refresh: jest.fn()
    };
    const provider = new TokenAuthProvider(tokenService);

    mockHttpClient.makeRequest.mockRejectedValueOnce({ status: 401, response: {} });

    const api = new ApiService();
    api['httpClient'] = mockHttpClient as any;
    api['cacheManager'] = mockCacheManager as any;
    api['retryManager'] = mockRetryManager as any;
    api['accountManager'] = mockAccountManager as any;
    api.setup({ provider: 'test', authProvider: provider, cacheTime: 0 });

    await expect(api.call({ method: 'GET', route: '/protected', accountId: 'id' }))
      .rejects
      .toThrow('No refresh token available');

    // Verify tokenService.refresh was never called
    expect(tokenService.refresh).not.toHaveBeenCalled();
  });

  it('shares one in-flight GET request with concurrent callers', async () => {
    let resolveRequest!: (value: any) => void;
    const pendingRequest = new Promise((resolve) => {
      resolveRequest = resolve;
    });
    const httpClient = { makeRequest: jest.fn().mockReturnValue(pendingRequest) };
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    const api = new ApiService();
    api['httpClient'] = httpClient as any;
    api.setup({ provider: 'test', authProvider: provider, cacheTime: 0 });

    const calls = Array.from({ length: 10 }, () =>
      api.call({ method: 'GET', route: '/shared' }),
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(httpClient.makeRequest).toHaveBeenCalledTimes(1);
    resolveRequest({ ok: true });

    await expect(Promise.all(calls)).resolves.toEqual(
      Array.from({ length: 10 }, () => ({ ok: true })),
    );
  });

  it('does not deduplicate mutations', async () => {
    const httpClient = { makeRequest: jest.fn().mockResolvedValue({ ok: true }) };
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    const api = new ApiService();
    api['httpClient'] = httpClient as any;
    api.setup({ provider: 'test', authProvider: provider, cacheTime: 0 });

    await Promise.all([
      api.call({ method: 'POST', route: '/items', body: { title: 'one' } }),
      api.call({ method: 'POST', route: '/items', body: { title: 'one' } }),
    ]);

    expect(httpClient.makeRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps authenticated cache entries separate by auth cache key', async () => {
    let authCacheKey = 'user-one';
    const authProvider = {
      getAuthCacheKey: jest.fn(async () => authCacheKey),
      getAuthHeaders: jest.fn(async () => ({ Authorization: `Bearer ${authCacheKey}` })),
    };
    const httpClient = {
      makeRequest: jest.fn(async (params) => ({ authorization: params.headers.Authorization })),
    };
    const api = new ApiService();
    api['httpClient'] = httpClient as any;
    api.setup({ provider: 'test', authProvider, cacheTime: 30_000 });

    await expect(api.call({ method: 'GET', route: '/profile' }))
      .resolves.toEqual({ authorization: 'Bearer user-one' });

    authCacheKey = 'user-two';

    await expect(api.call({ method: 'GET', route: '/profile' }))
      .resolves.toEqual({ authorization: 'Bearer user-two' });
    expect(httpClient.makeRequest).toHaveBeenCalledTimes(2);
  });

  it('releases a failed in-flight request so a later GET can retry', async () => {
    const httpClient = {
      makeRequest: jest.fn()
        .mockRejectedValueOnce(new Error('network failed'))
        .mockResolvedValueOnce({ ok: true }),
    };
    const provider = new BasicAuthProvider({ username: 'user', password: 'pass' });
    const api = new ApiService();
    api['httpClient'] = httpClient as any;
    api.setup({ provider: 'test', authProvider: provider, cacheTime: 0 });

    await expect(api.call({ method: 'GET', route: '/retryable' }))
      .rejects.toThrow('network failed');
    await expect(api.call({ method: 'GET', route: '/retryable' }))
      .resolves.toEqual({ ok: true });

    expect(httpClient.makeRequest).toHaveBeenCalledTimes(2);
  });

  it('refreshes credentials once for concurrent 401 responses on different GETs', async () => {
    let accessToken = 'stale';
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const authProvider = {
      getAuthHeaders: jest.fn(async () => ({ Authorization: `Bearer ${accessToken}` })),
      refreshAuth: jest.fn(async () => {
        await refreshGate;
        accessToken = 'fresh';
      }),
    };
    const attemptedRoutes = new Set<string>();
    const httpClient = {
      makeRequest: jest.fn(async (params) => {
        if (!attemptedRoutes.has(params.route)) {
          attemptedRoutes.add(params.route);
          throw { status: 401, response: { status: 401 } };
        }
        return { route: params.route, authorization: params.headers.Authorization };
      }),
    };
    const api = new ApiService();
    api['httpClient'] = httpClient as any;
    api.setup({ provider: 'test', authProvider, cacheTime: 0 });

    const requests = [
      api.call({ method: 'GET', route: '/one' }),
      api.call({ method: 'GET', route: '/two' }),
    ];

    await Promise.resolve();
    await Promise.resolve();
    expect(authProvider.refreshAuth).toHaveBeenCalledTimes(1);
    releaseRefresh();

    const results = await Promise.all(requests);
    expect(results).toEqual([
      { route: '/one', authorization: 'Bearer fresh' },
      { route: '/two', authorization: 'Bearer fresh' },
    ]);
    expect(authProvider.refreshAuth).toHaveBeenCalledTimes(1);
    expect(httpClient.makeRequest).toHaveBeenCalledTimes(4);
  });
});
