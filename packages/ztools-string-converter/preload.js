// preload.js - ZTools preload (CommonJS)
// Expose clipboard write to the renderer page
const { clipboard } = require("electron");

window.ztoolsPlugin = {
  // Write text to system clipboard
  copyText: (text) => {
    clipboard.writeText(text);
    return true;
  },
  // Read text from system clipboard
  readText: () => {
    return clipboard.readText();
  },
};
