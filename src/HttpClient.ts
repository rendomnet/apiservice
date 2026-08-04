import { ApiCallParams, ApiServiceLogger, Token } from './types';
import { FetchError } from './FetchError';
import { deserializeForm } from './form';

type FetchLike = typeof fetch;

function appendQueryParam(searchParams: URLSearchParams, key: string, value: unknown): void {
  if (value === null || value === undefined) return;

  if (Array.isArray(value)) {
    value.forEach((item) => appendQueryParam(searchParams, `${key}[]`, item));
    return;
  }

  if (value instanceof Date) {
    searchParams.append(key, value.toISOString());
    return;
  }

  if (typeof value === 'object') {
    Object.entries(value as Record<string, unknown>).forEach(([nestedKey, nestedValue]) => {
      appendQueryParam(searchParams, `${key}[${nestedKey}]`, nestedValue);
    });
    return;
  }

  searchParams.append(key, String(value));
}

function buildQueryString(queryParams?: URLSearchParams | Record<string, unknown>): string {
  if (!queryParams) return '';

  if (queryParams instanceof URLSearchParams) {
    return new URLSearchParams(queryParams).toString();
  }

  const searchParams = new URLSearchParams();
  Object.entries(queryParams).forEach(([key, value]) => {
    appendQueryParam(searchParams, key, value);
  });

  return searchParams.toString();
}

/**
 * Handles HTTP requests to external APIs
 */
export class HttpClient {
  private logger?: ApiServiceLogger;

  constructor(protected readonly fetchImpl: FetchLike = fetch, logger?: ApiServiceLogger) {
    this.logger = logger;
  }

  public setLogger(logger?: ApiServiceLogger): void {
    this.logger = logger;
  }

  /**
   * Make an HTTP request
   */
  public async makeRequest(apiParams: ApiCallParams, authToken: Token | Record<string, any>): Promise<any> {
    const {
      accountId,
      method,
      route,
      base,
      body,
      data,
      headers,
      queryParams,
      contentType = 'application/json',
      accessToken: forcedAccessToken,
      useAuth = true,
      files,
      abortSignal,
      onStream,
    } = apiParams;
    
    // Build URL and request body
    const normalizedMethod = method?.toUpperCase() as 'GET' | 'POST' | 'PUT' | 'DELETE';
    
    // Process query params
    let finalQueryParams: Record<string, any> = {};
    
    // Handle existing query params (support both URLSearchParams and object)
    if (queryParams) {
      if (queryParams instanceof URLSearchParams) {
        queryParams.forEach((val, key) => {
          finalQueryParams[key] = val;
        });
      } else {
        finalQueryParams = { ...(queryParams as any) };
      }
    }
    
    // For GET requests, merge body/data into query params
    if (normalizedMethod === 'GET') {
      if (body) {
        finalQueryParams = { ...finalQueryParams, ...body };
      }
      if (data) {
        finalQueryParams = { ...finalQueryParams, ...data };
      }
    }

    const url = this.buildUrl(base, route, finalQueryParams);
    const requestBody = body || data;
    
    // Handle file uploads
    const formData = this.prepareFormData(files);
    
    // Create fetch options
    const fetchOptions = this.buildFetchOptions({
      method: normalizedMethod,
      body: requestBody,
      formData,
      contentType,
      authToken,
      forcedAccessToken,
      useAuth,
      headers,
      abortSignal,
      onStream,
    });

    // Make the request
    try {
      this.logger?.debug?.(`Making API call to ${url}${onStream ? ' (streaming)' : ''}`);
      const response = await this.fetchImpl(url, fetchOptions);
      return await this.handleResponse(response, onStream);
    } catch (error: any) {
      throw error;
    }
  }

  /**
   * Build URL with query parameters
   */
  protected buildUrl(base: string | undefined, route?: string, queryParams?: any): string {
    const baseUrl = base || '';
    const routePath = route || '';
    if (baseUrl && /^https?:\/\//i.test(routePath)) {
      throw new TypeError('[HttpClient] route must be relative when base is provided; set base explicitly for another origin');
    }
    let url = baseUrl && routePath
      ? `${baseUrl.replace(/\/+$/, '')}/${routePath.replace(/^\/+/, '')}`
      : baseUrl || routePath;
    const queryString = buildQueryString(queryParams);
    if (queryString) {
      const fragmentIndex = url.indexOf('#');
      const urlWithoutFragment = fragmentIndex === -1 ? url : url.slice(0, fragmentIndex);
      const fragment = fragmentIndex === -1 ? '' : url.slice(fragmentIndex);
      const separator = urlWithoutFragment.includes('?')
        ? (/[?&]$/.test(urlWithoutFragment) ? '' : '&')
        : '?';
      url = `${urlWithoutFragment}${separator}${queryString}${fragment}`;
    }
    return url;
  }

  /**
   * Prepare form data for file uploads
   */
  protected prepareFormData(files?: File[]): FormData | null {
    if (!files) return null;
    
    const formData = deserializeForm(files);
    return formData;
  }

  /**
   * Build fetch options for request
   */
  protected buildFetchOptions({
    method,
    body,
    formData,
    contentType,
    authToken,
    forcedAccessToken,
    useAuth,
    headers,
    abortSignal,
    onStream,
  }: {
    method: string;
    body: any;
    formData: FormData | null;
    contentType: string;
    authToken: any;
    forcedAccessToken?: string;
    useAuth: boolean;
    headers?: Record<string, string>;
    abortSignal?: AbortSignal;
    onStream?: (chunk: string) => void;
  }): RequestInit {
    const allowedMethods = ['POST', 'PUT', 'PATCH'];
    
    return {
      method,
      signal: abortSignal,
      headers: {
        ...(useAuth && { 
          Authorization: `Bearer ${forcedAccessToken || authToken.access_token}` 
        }),
        ...(!formData && { 'content-type': contentType }),
        // If onStream is provided, we can optionally hint that we want an event stream,
        // but it's best to leave this to the user to define in headers if needed.
        // We'll add it by default to help with standard SSE APIs.
        ...(onStream && { 'Accept': 'text/event-stream' }),
        ...(headers || {}),
      },
      body: body && allowedMethods.includes(method) 
        ? JSON.stringify(body) 
        : (formData || null),
    };
  }

  /**
   * Handle API response
   */
  protected async handleResponse(response: Response, onStream?: (chunk: string) => void): Promise<any> {
    if (onStream && response.ok && response.body) {
      return this.handleStreamResponse(response, onStream);
    }

    let data = null;
    try {
      data = await response.json();
      this.logger?.debug?.('Response received', data);
    } catch (error) {
      // Response wasn't JSON, continue with null data
    }
    
    if (!response.ok) {
      throw new FetchError(response, data);
    }
    
    return data;
  }

  /**
   * Handle generic streaming response
   * This yields raw decoded string chunks directly to the caller.
   */
  protected async handleStreamResponse(response: Response, onStream: (chunk: string) => void): Promise<any> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder("utf-8");

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      if (chunk) {
        onStream(chunk);
      }
    }

    // Since this is a raw stream, we don't return a parsed JSON object.
    // The caller is responsible for maintaining state if they need a final return value.
    return null;
  }
}
