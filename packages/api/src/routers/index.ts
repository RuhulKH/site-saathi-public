import { publicProcedure, router } from "../index";
import { allocationsRouter } from "../modules/allocations/router";
import { builderRouter } from "../modules/builder/router";
import { bookingsRouter, holdsRouter, paymentsRouter } from "../modules/bookings/router";
import { kycRouter } from "../modules/kyc/router";
import { launchesRouter, registrationsRouter } from "../modules/launches/router";
import { duesRouter, milestonesRouter, paymentPlansRouter } from "../modules/payments/router";
import { plotsRouter } from "../modules/plots/router";
import { pricesRouter } from "../modules/prices/router";
import { refundsRouter } from "../modules/refunds/router";
import { requestsRouter } from "../modules/requests/router";
import { accessRouter } from "./access";
import { auditRouter } from "./audit";
import { customersRouter } from "./customers";
import { mapsRouter } from "./maps";
import { sitesRouter } from "./sites";
import { tenantsRouter } from "./tenants";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => {
    return "OK";
  }),
  access: accessRouter,
  allocations: allocationsRouter,
  audit: auditRouter,
  bookings: bookingsRouter,
  builder: builderRouter,
  customers: customersRouter,
  dues: duesRouter,
  holds: holdsRouter,
  kyc: kycRouter,
  launches: launchesRouter,
  maps: mapsRouter,
  milestones: milestonesRouter,
  payments: paymentsRouter,
  paymentPlans: paymentPlansRouter,
  plots: plotsRouter,
  prices: pricesRouter,
  refunds: refundsRouter,
  registrations: registrationsRouter,
  requests: requestsRouter,
  sites: sitesRouter,
  tenants: tenantsRouter,
});
export type AppRouter = typeof appRouter;
