const http = require("http");
const fs = require("fs");
const path = require("path");

const wwwDir = "/opt/tools/www";

http.createServer((req, res) => {
  let filePath = path.join(wwwDir, req.url === "/" ? "index.html" : req.url);
  
  // 安全检查
  if (!filePath.startsWith(wwwDir)) {
    res.writeHead(403); return res.end("Forbidden");
  }

  const ext = path.extname(filePath);
  const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404); return res.end("Not Found");
    }
    res.writeHead(200, { "Content-Type": mime[ext] || "text/plain" });
    res.end(data);
  });
}).listen(3000, "0.0.0.0", () => {
  console.log("🚀 工具导航首页 http://0.0.0.0:3000");
});
