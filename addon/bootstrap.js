/* eslint-disable no-undef */

var chromeHandle;

function install() {}

async function startup({ resourceURI, rootURI }) {
  await waitForZotero();
  rootURI = rootURI || (resourceURI && resourceURI.spec) || "";

  const classes = typeof Components !== "undefined" ? Components.classes : Cc;
  const interfaces = typeof Components !== "undefined" ? Components.interfaces : Ci;
  const startupService = classes[
    "@mozilla.org/addons/addon-manager-startup;1"
  ].getService(interfaces.amIAddonManagerStartup);

  chromeHandle = startupService.registerChrome(
    Services.io.newURI(rootURI + "manifest.json"),
    [
      ["content", "__addonRef__", rootURI + "content/"],
      ["locale", "__addonRef__", "zh-CN", rootURI + "locale/zh-CN/"],
      ["locale", "__addonRef__", "en-US", rootURI + "locale/en-US/"],
    ],
  );

  const ctx = { rootURI };
  ctx._globalThis = ctx;

  Services.scriptloader.loadSubScript(
    `${rootURI}content/scripts/__addonRef__.js`,
    ctx,
  );

  await Zotero.__addonInstance__?.hooks.onStartup();
}

async function onMainWindowLoad({ window }) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

async function shutdown({ resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) return;

  await Zotero.__addonInstance__?.hooks.onShutdown();

  rootURI = rootURI || (resourceURI && resourceURI.spec) || "";
  if (rootURI && typeof Cu !== "undefined" && typeof Cu.unload === "function") {
    try {
      Cu.unload(`${rootURI}content/scripts/__addonRef__.js`);
    } catch {}
  }

  chromeHandle?.destruct();
  chromeHandle = undefined;
}

function uninstall() {}

async function waitForZotero() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (typeof Zotero !== "undefined") {
      await Zotero.initializationPromise;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Zotero was not available during Notes-Plus startup");
}
