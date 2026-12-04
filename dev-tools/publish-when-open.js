// 蹲守 github.com 真实连通窗口（完整 TLS + HTTP 响应验证），连续 2 次成功后启动 ztools publish
const https = require("https");
const { spawn } = require("child_process");

function probe() {
  return new Promise((resolve) => {
    const req = https.request({
      hostname: "github.com",
      path: "/",
      method: "GET",
      timeout: 5000
    }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.on("error", () => resolve(false));
    req.end();
  });
}

(async () => {
  let streak = 0, tries = 0;
  console.log("[watcher] waiting for REAL github.com window (TLS+HTTP verified)...");
  while (streak < 2 && tries < 240) {
    tries++;
    const ok = await probe();
    streak = ok ? streak + 1 : 0;
    if (tries % 3 === 0) console.log("[watcher] try " + tries + " streak " + streak);
    if (!ok) await new Promise(r => setTimeout(r, 2000));
  }
  if (streak < 2) { console.log("[watcher] NO WINDOW after " + tries + " tries"); process.exit(2); }
  console.log("[watcher] REAL WINDOW OPEN - launching publish");
  const p = spawn("ztools", ["publish"], {
    stdio: "inherit", shell: true,
    cwd: "D:\\Library\\Documents\\Coding\\ztools-plugin\\packages\\ztools-keepass"
  });
  p.on("exit", (code) => { console.log("[watcher] publish exit " + code); process.exit(code); });
})();
