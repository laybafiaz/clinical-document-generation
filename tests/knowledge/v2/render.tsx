import React, { StrictMode, useState, type ReactNode } from "react";
import { render, act } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
export function renderRoute(children: ReactNode, initial: string, strictMode = false) {
  let change: (url: string) => void = () => {};
  const history = [initial];
  let index = 0;
  const router: AppRouterInstance = {
    bfcacheId: "synthetic",
    push: (url) => {
      history.splice(++index);
      history.push(url);
      change(url);
    },
    replace: (url) => {
      history[index] = url;
      change(url);
    },
    back: () => {
      if (index > 0) change(history[--index]);
    },
    forward: () => {
      if (index < history.length - 1) change(history[++index]);
    },
    refresh: () => {},
    prefetch: () => {},
  };
  function Harness() {
    const [location, setLocation] = useState(initial);
    change = setLocation;
    const url = new URL(location, "http://localhost:3001");
    return (
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value={url.pathname}>
          <SearchParamsContext.Provider value={url.searchParams}>{children}</SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    );
  }
  return {
    ...render(
      strictMode ? (
        <StrictMode>
          <Harness />
        </StrictMode>
      ) : (
        <Harness />
      ),
    ),
    router,
    location: () => history[index],
    navigate: (url: string) => act(() => router.push(url)),
  };
}
