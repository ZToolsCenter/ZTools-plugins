// 探测可用的 github.com IP：对每个候选 IP 发起真实 HTTPS 请求（SNI=github.com）
const https = require("https");
const candidates = [
  "140.82.112.3", "140.82.113.3", "140.82.114.3", "140.82.116.3",
  "140.82.121.3", "140.82.121.4", "20.205.243.166", "20.247.166.64",
  "20.27.177.113", "20.200.245.247", "20.26.156.215", "20.29.33.13"
];
function probe(ip) {
  return new Promise((resolve) => {
    const req = https.request({
      host: ip,
      servername: "github.com",
      method: "GET",
      path: "/",
      headers: { Host: "github.com" },
      timeout: 5000
    }, (res) => {
      res.resume();
      resolve("HTTP " + res.statusCode);
    });
    req.on("timeout", () => { req.destroy(); resolve("TIMEOUT"); });
    req.on("error", (e) => resolve("ERR " + e.code));
    req.end();
  });
}
(async () => {
  for (const ip of candidates) {
    const r = await probe(ip);
    console.log(ip + " => " + r);
  }
})();
