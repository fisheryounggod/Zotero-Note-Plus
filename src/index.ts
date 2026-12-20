import { addon } from "./addon";
import { ADDON_CONFIG } from "./core/constants";

if (typeof Zotero !== "undefined") {
  Zotero[ADDON_CONFIG.addonInstance] = addon;
}
