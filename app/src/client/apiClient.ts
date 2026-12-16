/**
 * @file CSRF-aware HTTP client respecting optional `APP_PREFIX`.
 */

import { buildClientUrl, getCsrfToken } from './core'

/** Typed wrapper around `fetch` responses returned by `ApiClient`. */
export interface ApiResponse<T = unknown> {
  ok: boolean
  status: number
  data?: T
  error?: string
}

/**
 * Lightweight fetch wrapper that automatically attaches `x-csrf-token` and prefixes URLs.
 */
export class ApiClient {
  /**
   * Performs a GET request returning parsed JSON.
   *
   * @param endpoint - Root-relative endpoint path (e.g. `/api/search/index`)
   * @returns Normalized ApiResponse
   */
  async get<T = unknown>(endpoint: string): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, { method: 'GET' })
  }

  /**
   * Performs a JSON POST request with automatic CSRF header injection.
   *
   * @param endpoint - Root-relative endpoint path
   * @param body - JSON payload
   * @returns Normalized ApiResponse
   */
  async post<T = unknown>(endpoint: string, body: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  /**
   * Performs a JSON PUT request with automatic CSRF header injection.
   *
   * @param endpoint - Root-relative endpoint path
   * @param body - JSON payload
   * @returns Normalized ApiResponse
   */
  async put<T = unknown>(endpoint: string, body: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  /**
   * Performs a JSON PATCH request with automatic CSRF header injection.
   *
   * @param endpoint - Root-relative endpoint path
   * @param body - JSON payload
   * @returns Normalized ApiResponse
   */
  async patch<T = unknown>(endpoint: string, body: unknown): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  /**
   * Performs a DELETE request with automatic CSRF header injection.
   *
   * @param endpoint - Root-relative endpoint path
   * @returns Normalized ApiResponse
   */
  async delete<T = unknown>(endpoint: string): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'DELETE',
    })
  }

  private async request<T>(endpoint: string, init: RequestInit): Promise<ApiResponse<T>> {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (init.method && init.method !== 'GET') {
      const csrf = getCsrfToken()
      if (csrf) {
        headers.set('x-csrf-token', csrf)
      }
    }

    try {
      const res = await fetch(buildClientUrl(endpoint), {
        ...init,
        headers,
        credentials: 'same-origin',
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: (payload as { error?: string }).error || `Request failed (${res.status})`,
        }
      }
      return {
        ok: true,
        status: res.status,
        data: payload as T,
      }
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : 'Network error',
      }
    }
  }
}

/** Shared singleton browser `ApiClient` instance with automatic CSRF and `APP_PREFIX` handling. */
export const apiClient = new ApiClient()
