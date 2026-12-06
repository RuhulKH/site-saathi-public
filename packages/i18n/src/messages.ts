import "./types";

import access from "../messages/en-IN/access.json";
import allocations from "../messages/en-IN/allocations.json";
import audit from "../messages/en-IN/audit.json";
import auth from "../messages/en-IN/auth.json";
import booking from "../messages/en-IN/booking.json";
import common from "../messages/en-IN/common.json";
import counter from "../messages/en-IN/counter.json";
import dashboard from "../messages/en-IN/dashboard.json";
import dev from "../messages/en-IN/dev.json";
import dues from "../messages/en-IN/dues.json";
import holds from "../messages/en-IN/holds.json";
import kyc from "../messages/en-IN/kyc.json";
import launch from "../messages/en-IN/launch.json";
import mapEditor from "../messages/en-IN/map-editor.json";
import map from "../messages/en-IN/map.json";
import money from "../messages/en-IN/money.json";
import nav from "../messages/en-IN/nav.json";
import plans from "../messages/en-IN/plans.json";
import plots from "../messages/en-IN/plots.json";
import prices from "../messages/en-IN/prices.json";
import receipt from "../messages/en-IN/receipt.json";
import requests from "../messages/en-IN/requests.json";
import schedule from "../messages/en-IN/schedule.json";
import siteProfile from "../messages/en-IN/site-profile.json";
import sites from "../messages/en-IN/sites.json";
import status from "../messages/en-IN/status.json";
import type { Locale } from "./config";

/** One file per area under `messages/<locale>/`; each file is one top level namespace. */
const enIN = {
  access,
  allocations,
  audit,
  auth,
  booking,
  common,
  counter,
  dashboard,
  dev,
  dues,
  holds,
  kyc,
  launch,
  map,
  mapEditor,
  money,
  nav,
  plans,
  plots,
  prices,
  receipt,
  requests,
  schedule,
  siteProfile,
  sites,
  status,
};

export type Messages = typeof enIN;

const byLocale: Record<Locale, Messages> = { "en-IN": enIN };

export function getMessages(locale: Locale): Messages {
  return byLocale[locale];
}
