import { useCallback, useEffect, useState } from 'react';
import type { NavTab } from '../components/Sidebar';

export type AppRoute =
  | { tab: 'chat'; sessionId: string }
  | {
      tab: 'kb' | 'dashboard' | 'api-keys' | 'settings' | 'health' | 'users';
      sessionId: '';
    };

export interface ParsedAppRoute {
  route: AppRoute;
  invalidChatToken: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a browser pathname into a strongly-typed application route.
 */
export function parseRoute(pathname: string): ParsedAppRoute {
  const normalized = pathname.replace(/\/+$/, '') || '/';

  if (normalized === '/') {
    return { route: { tab: 'chat', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/kb') {
    return { route: { tab: 'kb', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/dashboard') {
    return { route: { tab: 'dashboard', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/api-keys') {
    return { route: { tab: 'api-keys', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/settings') {
    return { route: { tab: 'settings', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/health') {
    return { route: { tab: 'health', sessionId: '' }, invalidChatToken: null };
  }
  if (normalized === '/users') {
    return { route: { tab: 'users', sessionId: '' }, invalidChatToken: null };
  }

  if (normalized.startsWith('/c/')) {
    let rawToken: string;
    try {
      rawToken = decodeURIComponent(normalized.slice(3));
    } catch {
      return {
        route: { tab: 'chat', sessionId: '' },
        invalidChatToken: normalized.slice(3) || '(invalid)',
      };
    }

    if (UUID_RE.test(rawToken)) {
      return {
        route: { tab: 'chat', sessionId: rawToken },
        invalidChatToken: null,
      };
    }
    return {
      route: { tab: 'chat', sessionId: '' },
      invalidChatToken: rawToken || '(empty)',
    };
  }

  return { route: { tab: 'chat', sessionId: '' }, invalidChatToken: null };
}

/**
 * Build a root-relative pathname from an application route.
 */
export function buildPath(route: AppRoute): string {
  if (route.tab === 'chat') {
    return route.sessionId ? `/c/${encodeURIComponent(route.sessionId)}` : '/';
  }
  return `/${route.tab}`;
}

/**
 * Map a top-level Sidebar tab to its default route.
 */
export function buildTabRoute(tab: NavTab): AppRoute {
  if (tab === 'chat') {
    return { tab: 'chat', sessionId: '' };
  }
  return { tab, sessionId: '' };
}

/**
 * Read a single query parameter value from the current browser URL.
 */
export function readQueryParam(key: string): string {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get(key) ?? '';
}

/**
 * Update URL query parameters in-place without triggering a full navigation.
 * Pass `null` or empty string to remove a parameter.
 */
export function replaceQueryParams(updates: Record<string, string | null>): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === '') {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  }
  const qs = params.toString();
  const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, '', nextUrl);
  }
}

/**
 * Sync application route state with browser History API (pushState/replaceState/popstate).
 */
export function useAppRoute() {
  const [parsed, setParsed] = useState<ParsedAppRoute>(() =>
    parseRoute(window.location.pathname)
  );

  useEffect(() => {
    const handlePopState = () => {
      setParsed(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const navigate = useCallback((nextRoute: AppRoute) => {
    const nextPath = buildPath(nextRoute);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setParsed({ route: nextRoute, invalidChatToken: null });
  }, []);

  const replace = useCallback((nextRoute: AppRoute) => {
    const nextPath = buildPath(nextRoute);
    if (window.location.pathname !== nextPath) {
      window.history.replaceState(null, '', nextPath);
    }
    setParsed({ route: nextRoute, invalidChatToken: null });
  }, []);

  return {
    route: parsed.route,
    invalidChatToken: parsed.invalidChatToken,
    navigate,
    replace,
  };
}
