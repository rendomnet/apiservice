# @rendomnet/apiservice - Architecture & Context

Welcome, AI Agent! This document serves as the architectural overview and context guide for the `@rendomnet/apiservice` library. It will help you understand the core design principles, layers, and specific features of the codebase when modifying or consuming this library.

## 📚 Library Overview
`@rendomnet/apiservice` is a robust, modular, TypeScript-first framework designed for making authenticated HTTP requests. It acts as an advanced wrapper around the native `fetch` API, providing features like caching, retries, standardized error handling, hooks, and streaming capabilities.

## 🏗 Core Components
The framework is built around a composition pattern, primarily orchestrating several dedicated "Managers" and "Providers" through the central `ApiService` class (found in `src/index.ts`).

### 1. Networking (`HttpClient.ts`)
The `HttpClient` handles request construction, URL building, query parameter serialization, and response parsing.
- Automatically handles content-type mapping (JSON vs Form Data).
- Throws standard `FetchError` on non-200 responses.
- **Streaming Support:** Includes a generic streaming handler (`handleStreamResponse`). If the `onStream` callback is provided in the request parameters, it injects the `Accept: text/event-stream` header and yields raw UTF-8 decoded string chunks directly to the caller via `TextDecoder`. It makes **no assumptions** about the payload schema (e.g., SSE, Ndjson, OpenAI format), leaving parsing responsibility to the consumer.

### 2. Authentication Providers (`src/`)
Authentication is abstracted into providers that implement the `AuthProvider` interface:
- **`ApiKeyAuthProvider`**: Appends API keys to headers or query parameters.
- **`BasicAuthProvider`**: Handles standard HTTP Basic Authentication.
- **`TokenAuthProvider`**: Manages OAuth/Bearer tokens, including token refresh logic.

### 3. Component Managers (`src/components.ts` and individual files)
- **`CacheManager`**: Memoizes responses based on route, method, and parameters. It is bypassed for streaming requests.
- **`RetryManager`**: Handles transient failures with exponential backoff and maximum attempt limits.
- **`HookManager`**: Provides request/response lifecycle hooks, usually tied to specific HTTP status codes (e.g., automatically triggering a token refresh on `401 Unauthorized`).
- **`AccountManager`**: Stores per-account metadata and state.

## 🌊 Streaming Best Practices
When interacting with the streaming capabilities:
- **Optional Parameter:** Streaming is initiated by passing the `onStream?: (chunk: string) => void` callback to `ApiService.call()`.
- **Raw Chunks:** The library returns raw decoded strings (e.g., `data: {"hello":"world"}\n\n`). **It does not parse JSON or SSE protocols natively.**
- **Cache Bypass:** Streaming requests intentionally bypass the `CacheManager` to prevent massive memory usage or partial cache hits.

## 🛠 Development Commands
- **Build:** `pnpm build` (uses `tsup`)
- **Type Check:** `pnpm type-check` (uses `tsc --noEmit`)
- **Test:** `pnpm test` (uses `jest`)
- **Clean:** `pnpm clean` (removes `dist/` directory)

## 📌 Coding Standards
- Maintain backward compatibility when altering public interfaces in `types.ts`.
- All network or state-mutating logic should be backed by unit tests (located in `__tests__/unit/`).
- Prefer native API methods (like `URLSearchParams` or `fetch`) over external dependencies wherever possible.
