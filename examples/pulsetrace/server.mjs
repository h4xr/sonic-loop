import fs from "node:fs";
import http from "node:http";

const PORT = Number(process.env.PORT || 4173);
const HTML = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(HTML);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`PulseTrace hypothetical SaaS running at http://localhost:${PORT}`);
});
