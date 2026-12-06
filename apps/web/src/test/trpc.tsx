import { BOOKING_ERROR_CODES, type BookingErrorReason } from "@site-saathi/api/modules/bookings/errors";
import { MAP_ERROR_CODES, type MapErrorReason } from "@site-saathi/api/modules/maps/errors";
import type { AppRouter } from "@site-saathi/api/routers/index";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { ReactElement } from "react";
import { vi } from "vitest";

import { TRPCProvider } from "@/utils/trpc";

import { renderWithIntl } from "./intl";

/** Answers one procedure's calls with its input. Throw `refusal(...)` to refuse it, or any error to fail it. */
export type Handler = (input: never) => unknown;

/**
 * A fake API for screen tests: each procedure path answers from its handler, a moment later as a
 * real server would. A path with no handler fails the call, so a test never passes on a call it did
 * not expect. `inputsOf` lists what each call to one path sent.
 */
export function fakeApi(handlers: Record<string, Handler>) {
  const calls: { path: string; input: unknown }[] = [];
  const link: TRPCLink<AppRouter> =
    () =>
    ({ op }) =>
      observable((observer) => {
        calls.push({ path: op.path, input: op.input });
        const handler = handlers[op.path];
        Promise.resolve()
          .then(() => {
            if (!handler) throw new Error(`unexpected call ${op.path}`);
            return handler(op.input as never);
          })
          .then(
            (data) => {
              observer.next({ result: { type: "data", data } });
              observer.complete();
            },
            (error: unknown) => observer.error(TRPCClientError.from<AppRouter>(error as Error)),
          );
      });
  return { link, inputsOf: (path: string) => calls.filter((call) => call.path === path).map((call) => call.input) };
}

/** A hold or booking call the server refused, as the browser receives it: its code and stable reason. */
export function refusal(reason: BookingErrorReason) {
  const code = BOOKING_ERROR_CODES[reason];
  return new TRPCClientError<AppRouter>(reason, {
    result: { error: { code: -32012, message: reason, data: { code, httpStatus: 400, path: "", reason } } },
  } as never);
}

/** A site or map call the server refused (spec 0007's MapError), as the browser receives it. */
export function mapRefusal(reason: MapErrorReason) {
  const code = MAP_ERROR_CODES[reason];
  return new TRPCClientError<AppRouter>(reason, {
    result: {
      error: { code: -32012, message: reason, data: { code, httpStatus: 400, path: "", reason, detail: null } },
    },
  } as never);
}

/** Renders a screen with the app's messages and a tRPC client that talks to `link`; `queryClient` is its cache. */
export function renderWithApi(ui: ReactElement, link: TRPCLink<AppRouter>) {
  const trpcClient = createTRPCClient<AppRouter>({ links: [link] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = renderWithIntl(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {ui}
      </TRPCProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, queryClient };
}

/** The site's live stream, driven by the test: stub it with `vi.stubGlobal("EventSource", FakeEventSource)`. */
export class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  close = vi.fn();
  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }

  /** Sends one plot status event, as the server publishes it after a commit. */
  plotStatus(event: { siteId: string; plotId: string; status: string; statusVersion: number }) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "plot.status", at: new Date().toISOString(), ...event }),
      }),
    );
  }

  /** Says the site's plan switch changed (spec 0009), as the server does after `sites.setShowPlan` commits. */
  showPlanChanged(siteId: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "site.show_plan_changed", siteId, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says a reserved plot request was sent, decided, or closed (spec 0014), as the server does after it commits. */
  requestsChanged(siteId: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "requests.changed", siteId, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says an allocation was added, changed, or ended (spec 0015), as the server does after commit. */
  allocationsChanged(siteId: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "allocations.changed", siteId, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says a hold's deadline or token changed, or it ended (spec 0016), as the server does after commit. */
  holdsChanged(siteId: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "holds.changed", siteId, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says a launch was saved, published, or cancelled (spec 0018), as the server does after commit. */
  launchChanged(siteId: string, launchId: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "launch.changed", siteId, launchId, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says the site's status moved (spec 0012), as the server does after a move commits. */
  statusChanged(siteId: string, status: string) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "site.status_changed", siteId, status, at: new Date().toISOString() }),
      }),
    );
  }

  /** Says a new map version was published (spec 0007), as the server does after the publish commits. */
  mapPublished(event: { siteId: string; layoutMapId: string; version: number }) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "map.published", at: new Date().toISOString(), ...event }),
      }),
    );
  }
}
