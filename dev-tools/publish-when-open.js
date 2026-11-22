// 蹲守 github.com 连通窗口，连续 2 次成功后启动 ztools publish
const net = require("net");
const { spawn } = require("child_process");
function probe() {
  return new Promise((resolve) => {
    const s = net.connect(443, "github.com", () => { s.destroy(); resolve(true); });
    s.on("error", () => resolve(false));
    setTimeout(() => { s.destroy(); resolve(false); }, 2500);
  });
}
(async () => {
  let streak = 0, tries = 0;
  console.log("[watcher] waiting for github.com window...");
  while (streak < 2 && tries < 240) {
    tries++;
    const ok = await probe();
    streak = ok ? streak + 1 : 0;
    if (tries % 5 === 0) console.log("[watcher] try " + tries + " streak " + streak);
    if (!ok) await new Promise(r => setTimeout(r, 2000));
  }
  if (streak < 2) { console.log("[watcher] NO WINDOW after " + tries + " tries"); process.exit(2); }
  console.log("[watcher] WINDOW OPEN - launching publish");
  const p = spawn("ztools", ["publish"], { stdio: "inherit", shell: true, cwd: "D:\\Library\\Documents\\Coding\\ztools-plugin\\packages\\ztools-keepass" });
  p.on("exit", (code) => { console.log("[watcher] publish exit " + code); process.exit(code); });
})();