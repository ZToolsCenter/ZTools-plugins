"use strict";

const winc = require("./winc");

window.wincApi = {
  platform: process.platform,
  list: () => winc.loadRecentProjects(),
  diagnose: () => winc.loadRecentDetailed(),
  open: (item) => winc.openProject(item),
  reveal: (item) => winc.revealFolder(item),
  configure: () => winc.configureWincExecutable(),
};
