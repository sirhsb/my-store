const express = require('express');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const admZip = require('adm-zip');
const { execFile, execSync } = require('child_process');

const app = express();
const PORT = process.env.PORT || 3456;

// 站点域名（备案后替换）
const SITE_DOMAIN = 'tools.example.com';

// 确保上传和输出目录存在
const uploadDir = path.join(__dirname, 'uploads');
const outputDir = path.join(__dirname, 'outputs');
[uploadDir, outputDir].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// 通用清理函数：处理完成 30 分钟后删除文件
function scheduleCleanup(filePath) {
  if (!filePath) return;
  setTimeout(() => {
    fs.unlink(filePath, () => {});
  }, 10 * 60 * 1000);
}

// 安全文件名：移除所有非法路径字符，最多 80 字符
function safeName(name, maxLen = 80) {
  if (typeof name !== 'string') return 'file';
  return name
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5\-_.()吀-鿿 　-〿]+/g, '_')
    .replace(/\.\./g, '_')
    .replace(/^[./\\]+/, '')
    .substring(0, maxLen);
}

// 安全检查：确认文件路径在允许的目录内
function assertInDir(targetPath, allowedDir) {
  const resolved = path.resolve(targetPath);
  const allowed = path.resolve(allowedDir);
  if (!resolved.startsWith(allowed + path.sep) && resolved !== allowed) {
    const err = new Error('路径越权');
    err.code = 'SECURITY';
    throw err;
  }
}

// Multer 配置 - 单文件 200MB
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + safeName(file.originalname))
});
const upload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      return cb(new Error('只支持 PDF 文件'), false);
    }
    cb(null, true);
  }
});

// 多文件上传（合并用，每文件 200MB，最多 20 个文件）
const uploadMulti = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024, files: 20 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype !== 'application/pdf') {
      return cb(new Error('只支持 PDF 文件'), false);
    }
    cb(null, true);
  }
});

// ============================================================
// 安全配置
// ============================================================

// API 限流：每个 IP 每分钟最多 30 次 API 请求
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后再试' }
});

// 文件上传限流：每个 IP 每分钟最多 10 次上传
const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '上传过于频繁，请稍后再试' }
});

// ============================================================
// SEO 元数据配置
// ============================================================
const seoMeta = {
  '/': { title: 'PDF 工具箱 - 免费在线PDF处理，压缩/合并/拆分/水印/签名', desc: '免费在线 PDF 工具箱，支持压缩、合并、拆分、格式转换、加密解密、添加水印、电子签名。无需注册，文件不上传第三方，处理完成自动删除。', keywords: 'PDF压缩,PDF合并,PDF拆分,PDF转图片,图片转PDF,PDF水印,PDF签名,在线PDF工具,免费PDF处理' },
  '/compress': { title: 'PDF 压缩 - 免费在线压缩PDF文件 | PDF 工具箱', desc: '在线免费压缩 PDF 文件，减小文件体积方便传输和存储。支持调节压缩质量，最大200MB，无需上传第三方。', keywords: 'PDF压缩,压缩PDF,在线压缩PDF,PDF压缩工具' },
  '/merge': { title: 'PDF 合并 - 在线合并多个PDF文件 | PDF 工具箱', desc: '免费在线合并多个 PDF 文件为一个文档。支持最多20个文件，无需注册，处理完自动删除。', keywords: 'PDF合并,合并PDF,在线合并PDF,PDF合并工具' },
  '/split': { title: 'PDF 拆分 - 在线拆分PDF文件 | PDF 工具箱', desc: '免费在线拆分 PDF 文件，支持按页数拆分、按页码范围提取、每页单独导出。', keywords: 'PDF拆分,拆分PDF,在线拆分PDF,PDF提取页面' },
  '/convert': { title: 'PDF 格式转换 - PDF转图片/图片转PDF | PDF 工具箱', desc: '免费在线 PDF 格式转换，支持 PDF 转图片（PNG/JPG）和图片转 PDF，无需注册即用。', keywords: 'PDF转图片,图片转PDF,PDF格式转换,在线转换' },
  '/toimage': { title: 'PDF 转图片 - 提取PDF每一页为高清图片 | PDF 工具箱', desc: '免费在线将 PDF 每一页转换为高清 PNG 或 JPG 图片，支持页面选择器可单独导出。', keywords: 'PDF转图片,PDF提取图片,PDF转PNG,PDF转JPG' },
  '/encrypt': { title: 'PDF 加密解密 - 在线设置/移除PDF密码 | PDF 工具箱', desc: '免费在线设置 PDF 密码保护（AES-256加密）或移除已有密码，无需注册，安全可靠。', keywords: 'PDF加密,PDF解密,PDF密码,PDF保护,在线PDF加密' },
  '/watermark': { title: 'PDF 水印 - 在线为PDF添加文字水印 | PDF 工具箱', desc: '免费在线为 PDF 添加自定义文字水印，支持字体大小、颜色、透明度、旋转角度调节，立即预览。', keywords: 'PDF水印,添加水印,PDF加水印,在线水印,PDF保护' },
  '/sign': { title: 'PDF 电子签名 - 在线在PDF上签名 | PDF 工具箱', desc: '免费在线在 PDF 文件上绘制或上传电子签名，支持触屏绘制，可选择签名位置和大小。无需注册。', keywords: 'PDF签名,电子签名,PDF签章,在线签名,电子签章' },
'/shipping': { title: '海运物流计价器 - 在线计算计费重量 | 工具大全', desc: '免费在线海运物流计价工具，输入箱数、长宽高和重量，自动计算体积重量和计费重量。', keywords: '海运计价,物流计价,体积重量,计费重量,海运物流' },
'/retirement': { title: '退休年龄计算器 - 延迟退休与社保缴费计算 | 工具大全', desc: '免费在线退休年龄计算器，按最新延迟退休政策计算退休时间、社保还需缴纳多少年。支持男女/工人干部区分。', keywords: '退休年龄计算,延迟退休,社保缴费,退休时间计算,社保年限' }
};

// ============================================================
// 页面路由 + SEO 注入
// ============================================================
const publicRoot = path.resolve(__dirname, 'public');
const pages = ['/', '/compress', '/merge', '/split', '/convert', '/toimage', '/encrypt', '/watermark', '/sign', '/shipping', '/retirement', '/mortgage', '/tax', '/housing-fund'];
pages.forEach(p => {
  const file = p === '/' ? 'index.html' : p.slice(1) + '.html';
  app.get(p, (req, res) => {
    const filePath = path.join(publicRoot, file);
    if (!fs.existsSync(filePath)) return res.redirect('/');
    let html = fs.readFileSync(filePath, 'utf-8');
    const meta = seoMeta[p] || seoMeta['/'];
    const inject = ['',
      '  <meta name="description" content="' + meta.desc + '" />',
      '  <meta name="keywords" content="' + meta.keywords + '" />',
      '  <meta name="robots" content="index,follow" />',
      '  <link rel="canonical" href="https://pdf-tools.cn' + p + '" />',
      '  <meta property="og:title" content="' + meta.title + '" />',
      '  <meta property="og:description" content="' + meta.desc + '" />',
      '  <meta property="og:type" content="website" />',
      '  <meta property="og:url" content="https://pdf-tools.cn' + p + '" />',
      '  <meta name="twitter:card" content="summary_large_image" />'
    ].join('\n');
    html = html.replace('</head>', inject + '\n</head>');
    // 首页额外加 JSON-LD 结构化数据
    if (p === '/') {
      const ldJson = {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": "PDF 工具箱",
        "url": "https://pdf-tools.cn",
        "description": seoMeta['/'].desc,
        "applicationCategory": "UtilityApplication",
        "operatingSystem": "All",
        "offers": {
          "@type": "Offer",
          "price": "0",
          "priceCurrency": "CNY"
        }
      };
      html = html.replace('</head>', '  <script type="application/ld+json">' + JSON.stringify(ldJson) + '\n  </script>\n</head>');
    }
    res.send(html);
  });
});

// robots.txt & sitemap
app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.sendFile(path.join(publicRoot, 'robots.txt'));
});
app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml');
  res.sendFile(path.join(publicRoot, 'sitemap.xml'));
});

// 静态文件服务（放在页面路由之后，CSS/JS 等资源可以正常访问）
app.use(express.static(path.join(__dirname, 'public'), {
  index: false // 禁止自动 index.html，让页面路由处理
}));

// ============================================================
// 通用下载
// ============================================================
app.get(/^\/download\/(.+)$/, (req, res) => {
  const filename = req.params[0];
  const filePath = path.join(outputDir, filename);
  
  const realOutputDir = path.resolve(outputDir);
  const realFilePath = path.resolve(filePath);
  if (!realFilePath.startsWith(realOutputDir)) {
    return res.status(403).json({ error: '非法的文件路径' });
  }

  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return res.status(404).json({ error: '文件已过期或不存在' });
    }
    
    const stat = fs.statSync(filePath);
    
    // 提取原始文件名
    let displayName = filename;
    // 去掉前缀
    displayName = displayName.replace(/^(compressed|merged|split|converted|toimage)-\d+-/, '');
    if (!displayName.match(/\.\w+$/)) displayName += '.pdf';
    
    const ext = path.extname(displayName) || '.pdf';
    const mimeMap = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.png': 'image/png', '.zip': 'application/zip' };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${displayName}"`);
    res.setHeader('Content-Length', stat.size);
    
    const readStream = fs.createReadStream(filePath);
    readStream.pipe(res);
    readStream.on('error', (err) => {
      console.error('下载流错误:', err.message);
      if (!res.headersSent) res.status(500).json({ error: '文件读取失败' });
    });
  } catch (err) {
    console.error('下载错误:', err.message);
    res.status(500).json({ error: '文件读取失败: ' + err.message });
  }
});

// ============================================================
// 1. PDF 压缩 API
// ============================================================
function getGhostscriptSettings(quality) {
  if (quality >= 99) return { pdfsettings: '/prepress', extraArgs: [] };
  if (quality >= 85) return { pdfsettings: '/prepress', extraArgs: [] };
  if (quality >= 70) return { pdfsettings: '/printer', extraArgs: [] };
  if (quality >= 50) return { pdfsettings: '/ebook', extraArgs: [] };
  if (quality >= 35) return { pdfsettings: '/ebook', extraArgs: ['-dColorImageResolution=100', '-dGrayImageResolution=100', '-dMonoImageResolution=150'] };
  if (quality >= 20) return { pdfsettings: '/screen', extraArgs: ['-dColorImageResolution=90', '-dGrayImageResolution=90', '-dMonoImageResolution=120'] };
  if (quality >= 10) return { pdfsettings: '/screen', extraArgs: ['-dColorImageResolution=72', '-dGrayImageResolution=72', '-dMonoImageResolution=96'] };
  return { pdfsettings: '/screen', extraArgs: ['-dColorImageResolution=54', '-dGrayImageResolution=54', '-dMonoImageResolution=72', '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true', '-dDownsampleMonoImages=true'] };
}

app.post('/api/compress', apiLimiter, upload.single('pdf'), async (req, res) => {
  let inputPath = null;
  let outputPath = null;
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    inputPath = req.file.path;
    const quality = Math.min(100, Math.max(1, parseInt(req.body.quality) || 70));
    const originalSize = fs.statSync(inputPath).size;
    const originalName = safeName(req.file.originalname.replace(/\.pdf$/i, ''));
    console.log(`[压缩] ${safeName(req.file.originalname, 60)} | 质量:${quality} | 原始:${(originalSize / 1024 / 1024).toFixed(2)}MB`);

    if (quality >= 99) {
      outputPath = path.join(outputDir, `compressed-${req.file.filename}`);
      fs.copyFileSync(inputPath, outputPath);
      scheduleCleanup(outputPath);
      return res.json({ success: true, originalName, originalSize, compressedSize: originalSize, ratio: 0.0, pageCount: 0, quality, downloadUrl: `/download/${path.basename(outputPath)}`, note: '接近无损模式' });
    }

    const settings = getGhostscriptSettings(quality);
    outputPath = path.join(outputDir, `compressed-${req.file.filename}`);
    const gsArgs = [
      '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.7', '-dPDFSETTINGS=' + settings.pdfsettings,
      '-dNOPAUSE', '-dQUIET', '-dBATCH', '-dDetectDuplicateImages=true', '-dFastWebView=true',
      '-dEmbedAllFonts=true', '-dSubsetFonts=true', '-dCompressFonts=true', '-dCompressPages=true',
      '-dUseFlateCompression=true', '-dDownsampleColorImages=true', '-dDownsampleGrayImages=true',
      '-dDownsampleMonoImages=true', '-dAutoFilterColorImages=true', '-dAutoFilterGrayImages=true',
      ...(settings.extraArgs || []), '-sOutputFile=' + outputPath, inputPath
    ];

    await new Promise((resolve, reject) => {
      execFile('gs', gsArgs, { timeout: 600000 }, (error, stdout, stderr) => {
        if (error && (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0)) return reject(new Error(stderr || error.message));
        resolve();
      }).stdin.end();
    });

    if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) fs.copyFileSync(inputPath, outputPath);

    const compressedSize = fs.statSync(outputPath).size;
    if (compressedSize >= originalSize) {
      fs.copyFileSync(inputPath, outputPath);
      const newSize = fs.statSync(outputPath).size;
      return res.json({ success: true, originalName, originalSize, compressedSize: newSize, ratio: 0.0, pageCount: 0, quality, downloadUrl: `/download/${path.basename(outputPath)}`, note: '已用最佳质量处理' });
    }

    const ratio = ((1 - compressedSize / originalSize) * 100).toFixed(1);
    console.log(`[完成] ${(originalSize/1024/1024).toFixed(2)}MB → ${(compressedSize/1024/1024).toFixed(2)}MB (${ratio}%)`);

    let pageCount = 0;
    try {
      const { PDFDocument } = require('pdf-lib');
      pageCount = (await PDFDocument.load(fs.readFileSync(inputPath), { ignoreEncryption: true })).getPageCount();
    } catch(e) {}

    scheduleCleanup(outputPath);
    res.json({ success: true, originalName, originalSize, compressedSize, ratio: parseFloat(ratio), pageCount, quality, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[压缩错误]', err.message);
    if (outputPath && fs.existsSync(outputPath)) try { fs.unlinkSync(outputPath); } catch(e) {}
    if (inputPath && fs.existsSync(inputPath) && outputPath) {
      try {
        fs.copyFileSync(inputPath, outputPath);
        const originalSize = fs.statSync(inputPath).size;
        const originalName = safeName(req.file.originalname.replace(/\.pdf$/i, ''));
        return res.json({ success: true, originalName, originalSize, compressedSize: originalSize, ratio: 0, pageCount: 0, quality: 100, downloadUrl: `/download/${path.basename(outputPath)}`, note: '压缩引擎异常，已返回原始文件' });
      } catch(e) {}
    }
    res.status(500).json({ error: '压缩失败: ' + err.message });
  } finally {
    if (inputPath) fs.unlink(inputPath, () => {});
  }
});

// ============================================================
// 2. PDF 合并 API
// ============================================================
app.post('/api/merge', apiLimiter, uploadMulti.array('pdfs', 20), async (req, res) => {
  const inputPaths = [];
  let outputPath = null;
  try {
    if (!req.files || req.files.length < 2) return res.status(400).json({ error: '请至少上传 2 个 PDF 文件' });
    
    // 按文件名排序
    req.files.sort((a, b) => a.originalname.localeCompare(b.originalname));
    const filePaths = req.files.map(f => f.path);
    inputPaths.push(...filePaths);
    
    const names = req.files.map(f => f.originalname.replace(/\.pdf$/i, ''));
    const timestamp = Date.now();
    outputPath = path.join(outputDir, `merged-${timestamp}-merged.pdf`);

    console.log(`[合并] ${req.files.length} 个文件: ${names.join(', ')}`);

    // 使用 Ghostscript 合并
    const gsArgs = [
      '-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.7',
      '-dNOPAUSE', '-dQUIET', '-dBATCH',
      '-sOutputFile=' + outputPath,
      ...filePaths
    ];

    await new Promise((resolve, reject) => {
      execFile('gs', gsArgs, { timeout: 600000 }, (error, stdout, stderr) => {
        if (error && (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0)) return reject(new Error(stderr || error.message));
        resolve();
      }).stdin.end();
    });

    const mergedSize = fs.statSync(outputPath).size;
    console.log(`[合并完成] ${(mergedSize/1024/1024).toFixed(2)}MB`);

    let pageCount = 0;
    try {
      const { PDFDocument } = require('pdf-lib');
      pageCount = (await PDFDocument.load(fs.readFileSync(outputPath), { ignoreEncryption: true })).getPageCount();
    } catch(e) {}

    scheduleCleanup(outputPath);
    res.json({ success: true, fileCount: req.files.length, pageCount, mergedSize, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[合并错误]', err.message);
    res.status(500).json({ error: '合并失败: ' + err.message });
  } finally {
    inputPaths.forEach(p => fs.unlink(p, () => {}));
  }
});

// ============================================================
// 3. PDF 拆分 API
// ============================================================
app.post('/api/split', apiLimiter, upload.single('pdf'), async (req, res) => {
  let inputPath = null;
  let outputPath = null;
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    inputPath = req.file.path;
    const mode = req.body.mode || 'pages'; // pages=按每页拆, ranges=按范围拆
    const rangeInput = req.body.ranges || ''; // 例如 "1-3,5-7"
    const originalName = req.file.originalname.replace(/\.pdf$/i, '');
    
    // 获取总页数
    const { PDFDocument } = require('pdf-lib');
    const srcBytes = fs.readFileSync(inputPath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const totalPages = srcDoc.getPageCount();
    
    console.log(`[拆分] ${req.file.originalname} | ${totalPages}页 | 模式:${mode} | 范围:${rangeInput}`);

    if (mode === 'pages') {
      // 每页一个文件 → 打成 zip
      const zipPath = path.join(outputDir, `split-${Date.now()}-${originalName}-pages.zip`);
      // 先生成所有单页 PDF
      const pageFiles = [];
      for (let i = 0; i < totalPages; i++) {
        const newDoc = await PDFDocument.create();
        const [page] = await newDoc.copyPages(srcDoc, [i]);
        newDoc.addPage(page);
        const pageBytes = await newDoc.save();
        const pageFile = path.join(outputDir, `split-${Date.now()}-page-${i+1}-of-${totalPages}.pdf`);
        fs.writeFileSync(pageFile, pageBytes);
        pageFiles.push(pageFile);
      }
      
      // 打成 zip（如果没有 zip 命令就用 pdf-lib 先合并）
      // 这里给多个下载链接比 zip 更友好
      const downloadUrls = pageFiles.map((pf, i) => {
        return { page: i + 1, url: `/download/${path.basename(pf)}` };
      });
      
      outputPath = pageFiles[0]; // 记录第一个文件以便清理
      scheduleCleanup(outputPath);
      console.log(`[拆分完成] ${totalPages}页 → ${totalPages}个文件`);
      res.json({ success: true, mode: 'pages', totalPages, files: downloadUrls });
    } else if (mode === 'ranges') {
      // 按范围拆分
      if (!rangeInput) return res.status(400).json({ error: '请指定页码范围' });
      const ranges = rangeInput.split(',').map(r => r.trim()).filter(Boolean);
      const rangeFiles = [];
      
      for (const range of ranges) {
        const match = range.match(/^(\d+)(?:-(\d+))?$/);
        if (!match) continue;
        const start = parseInt(match[1]) - 1;
        const end = match[2] ? parseInt(match[2]) - 1 : start;
        if (start < 0 || end >= totalPages || start > end) continue;
        
        const newDoc = await PDFDocument.create();
        for (let i = start; i <= end; i++) {
          const [page] = await newDoc.copyPages(srcDoc, [i]);
          newDoc.addPage(page);
        }
        const pageBytes = await newDoc.save();
        const rangeFile = path.join(outputDir, `split-${Date.now()}-${originalName}-p${start+1}-${end+1}.pdf`);
        fs.writeFileSync(rangeFile, pageBytes);
        rangeFiles.push({ range: `${start+1}-${end+1}`, url: `/download/${path.basename(rangeFile)}` });
      }
      
      if (rangeFiles.length === 0) return res.status(400).json({ error: '页码范围无效' });
      
      outputPath = rangeFiles[0].url; // 标记清理
      // 清理所有 range 文件
      rangeFiles.forEach(f => {
        const fp = path.join(outputDir, path.basename(f.url));
        scheduleCleanup(fp);
      });
      
      console.log(`[拆分完成] ${totalPages}页 → ${rangeFiles.length}个文件`);
      res.json({ success: true, mode: 'ranges', totalPages, files: rangeFiles });
    }
  } catch (err) {
    console.error('[拆分错误]', err.message);
    res.status(500).json({ error: '拆分失败: ' + err.message });
  } finally {
    if (inputPath) fs.unlink(inputPath, () => {});
  }
});

// ============================================================
// 4. PDF 转图片 API (支持选择页码范围)
// ============================================================
app.post('/api/toimage', apiLimiter, upload.single('pdf'), async (req, res) => {
  let inputPath = null;
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    inputPath = req.file.path;
    const dpi = parseInt(req.body.dpi) || 150;
    const format = req.body.format || 'jpg';
    const pageRange = req.body.pages || 'all'; // 'all' 或 '1-3,5-7'
    const originalName = req.file.originalname.replace(/\.pdf$/i, '');
    const timestamp = Date.now();
    
    const devName = format === 'png' ? 'png16m' : 'jpeg';
    const ext = format === 'png' ? '.png' : '.jpg';
    
    // 先用 pdf-lib 获取总页数并解析页码范围
    const { PDFDocument } = require('pdf-lib');
    const srcBytes = fs.readFileSync(inputPath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const totalPages = srcDoc.getPageCount();
    
    let pagesToConvert;
    if (pageRange === 'all') {
      pagesToConvert = Array.from({ length: totalPages }, (_, i) => i + 1);
    } else {
      // 解析用户的页码范围
      const ranges = pageRange.split(',').map(r => r.trim()).filter(Boolean);
      const pageSet = new Set();
      for (const range of ranges) {
        const match = range.match(/^(\d+)(?:-(\d+))?$/);
        if (!match) continue;
        const start = parseInt(match[1]);
        const end = match[2] ? parseInt(match[2]) : start;
        for (let p = Math.max(1, start); p <= Math.min(totalPages, end); p++) {
          pageSet.add(p);
        }
      }
      pagesToConvert = [...pageSet].sort((a, b) => a - b);
    }
    
    if (pagesToConvert.length === 0) return res.status(400).json({ error: '页码范围无效' });
    
    // 先用 Ghostscript 转全部图片（把整个 PDF 转成图片流）
    // 然后只保留需要的页面
    const gsPattern = path.join(outputDir, `toimage-${timestamp}-${originalName}-%d${ext}`);
    const gsArgs = [
      '-sDEVICE=' + devName,
      `-r${dpi}x${dpi}`,
      '-dNOPAUSE', '-dQUIET', '-dBATCH',
      '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
      '-sOutputFile=' + gsPattern,
      inputPath
    ];

    await new Promise((resolve, reject) => {
      execFile('gs', gsArgs, { timeout: 600000 }, (error, stdout, stderr) => {
        if (error) {
          const hasOutput = fs.readdirSync(outputDir).some(f => f.startsWith(`toimage-${timestamp}`));
          if (hasOutput) return resolve();
          return reject(new Error(stderr || error.message));
        }
        resolve();
      }).stdin.end();
    });

    // 收集指定页的图片
    const dirFiles = fs.readdirSync(outputDir).filter(f => f.startsWith(`toimage-${timestamp}`));
    const imageFiles = [];
    for (const p of pagesToConvert) {
      const pattern = `toimage-${timestamp}-${originalName}-${p}`;
      // ghostscript 页码从1开始
      const found = dirFiles.find(f => f.startsWith(pattern));
      if (found) {
        imageFiles.push({ page: p, url: `/download/${found}` });
      }
    }
    
    // 清理不需要的图片文件（非选定页）
    dirFiles.forEach(f => {
      const fp = path.join(outputDir, f);
      const pageMatch = f.match(/-(\d+)\.(jpg|png)$/);
      if (pageMatch) {
        const num = parseInt(pageMatch[1]);
        if (!pagesToConvert.includes(num)) {
          fs.unlink(fp, () => {});
        } else {
          scheduleCleanup(fp);
        }
      }
    });
    
    // 生成 zip 压缩包
    const zipName = `${originalName}-images-${timestamp}.zip`;
    const zipPath = path.join(outputDir, zipName);
    const zip = new admZip();
    for (const f of imageFiles) {
      const fullPath = path.join(outputDir, path.basename(f.url));
      if (fs.existsSync(fullPath)) {
        zip.addLocalFile(fullPath);
      }
    }
    zip.writeZip(zipPath);
    scheduleCleanup(zipPath);
    
    console.log(`[转图片完成] ${imageFiles.length} 页图片 (选自 ${totalPages} 页)`);
    res.json({ success: true, format, dpi, totalPages: pagesToConvert.length, files: imageFiles, downloadAllUrl: `/download/${zipName}` });
  } catch (err) {
    console.error('[转图片错误]', err.message);
    res.status(500).json({ error: '转图片失败: ' + err.message });
  } finally {
    if (inputPath) fs.unlink(inputPath, () => {});
  }
});

// 水印上传：PDF + PNG 叠加图
const uploadWatermark = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024, files: 2 },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'pdf') {
      if (file.mimetype !== 'application/pdf') return cb(new Error('PDF 字段只支持 PDF 文件'), false);
    } else if (file.fieldname === 'overlay') {
      if (file.mimetype !== 'image/png') return cb(new Error('叠加图只支持 PNG 格式'), false);
    }
    cb(null, true);
  }
});

// 图片上传 → 用于多图片转PDF
const uploadImages = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024, files: 50 },
  fileFilter: (req, file, cb) => {
    // 允许图片和 PDF（PDF→JPG 需要传 PDF）
    if (!file.mimetype.startsWith('image/') && file.mimetype !== 'application/pdf') {
      return cb(new Error('只支持图片和 PDF 文件'), false);
    }
    cb(null, true);
  }
});

// ============================================================
// 5. PDF 格式转换 API (PDF↔JPG，多图片→PDF)
// ============================================================
app.post('/api/convert', apiLimiter, uploadImages.array('files', 50), async (req, res) => {
  const inputPaths = [];
  let outputPath = null;
  try {
    const convertTo = req.body.to || 'jpg'; // jpg 或 pdf
    const timestamp = Date.now();
    
    console.log(`[格式转换] ${convertTo} | 文件数: ${req.files?.length || 1}`);

    if (convertTo === 'jpg') {
      // PDF → JPG（第一页）
      if (!req.files || req.files.length === 0) return res.status(400).json({ error: '请上传文件' });
      const file = req.files[0];
      inputPaths.push(file.path);
      if (file.mimetype !== 'application/pdf') return res.status(400).json({ error: 'PDF 转 JPG 请上传 PDF 文件' });
      
      const originalName = file.originalname.replace(/\.pdf$/i, '');
      outputPath = path.join(outputDir, `converted-${timestamp}-${originalName}.jpg`);
      const gsArgs = [
        '-sDEVICE=jpeg', '-r150x150',
        '-dNOPAUSE', '-dQUIET', '-dBATCH',
        '-dFirstPage=1', '-dLastPage=1',
        '-dTextAlphaBits=4', '-dGraphicsAlphaBits=4',
        '-sOutputFile=' + outputPath,
        file.path
      ];
      await new Promise((resolve, reject) => {
        execFile('gs', gsArgs, { timeout: 60000 }, (error, stdout, stderr) => {
          if (error && (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0)) return reject(new Error(stderr || error.message));
          resolve();
        }).stdin.end();
      });
      console.log(`[转换完成] ${file.originalname} → JPG`);
      scheduleCleanup(outputPath);
      return res.json({ success: true, downloadUrl: `/download/${path.basename(outputPath)}`, from: 'pdf', to: 'jpg' });
      
    } else if (convertTo === 'pdf') {
      // 多图片 → PDF
      if (!req.files || req.files.length === 0) return res.status(400).json({ error: '请上传至少一张图片' });
      
      const { PDFDocument } = require('pdf-lib');
      const doc = await PDFDocument.create();
      const names = [];
      
      // 按文件名排序图片
      req.files.sort((a, b) => a.originalname.localeCompare(b.originalname));
      
      for (const file of req.files) {
        inputPaths.push(file.path);
        names.push(file.originalname);
        if (!file.mimetype.startsWith('image/')) continue;
        
        const imgBytes = fs.readFileSync(file.path);
        let image;
        if (file.mimetype === 'image/png') image = await doc.embedPng(imgBytes);
        else if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg') image = await doc.embedJpg(imgBytes);
        else continue;
        
        const page = doc.addPage([image.width, image.height]);
        page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
      }
      
      const pages = doc.getPageCount();
      if (pages === 0) return res.status(400).json({ error: '没有有效的图片文件' });
      
      const baseName = names.length === 1 ? names[0].replace(/\.(jpg|jpeg|png)$/i, '') : `${names.length}images`;
      outputPath = path.join(outputDir, `converted-${timestamp}-${baseName}.pdf`);
      fs.writeFileSync(outputPath, await doc.save());
      
      console.log(`[转换完成] ${names.length} 张图片 → PDF (${pages}页)`);
      scheduleCleanup(outputPath);
      return res.json({ success: true, imageCount: names.length, totalPages: pages, downloadUrl: `/download/${path.basename(outputPath)}`, from: 'image', to: 'pdf' });
      
    } else {
      return res.status(400).json({ error: '不支持的转换类型' });
    }
  } catch (err) {
    console.error('[转换错误]', err.message);
    res.status(500).json({ error: '转换失败: ' + err.message });
  } finally {
    inputPaths.forEach(p => fs.unlink(p, () => {}));
  }
});

// ============================================================
// API: 加密/解密 PDF
// ============================================================
// POST /api/encrypt  - 设置密码
// POST /api/decrypt  - 移除密码

const PDFDocument = require('pdf-lib').PDFDocument;

app.post('/api/encrypt', apiLimiter, upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    const password = req.body.password;
    if (!password) return res.status(400).json({ error: '请设置密码' });
    if (typeof password !== 'string' || password.length > 128) {
      return res.status(400).json({ error: '密码长度不能超过 128 个字符' });
    }
    const inputPath = req.file.path;
    const timestamp = Date.now();
    const baseName = safeName(req.file.originalname.replace(/\.[^.]+$/, ''), 60) || 'encrypted';
    const outputPath = path.join(outputDir, `${baseName}-encrypted-${timestamp}.pdf`);
    await new Promise((resolve, reject) => {
      execFile('qpdf', ['--encrypt', password, password, '256', '--', inputPath, outputPath], (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr || '加密失败'));
        resolve();
      });
    });
    scheduleCleanup(inputPath);
    scheduleCleanup(outputPath);
    console.log(`[加密成功] ${req.file.originalname} → ${path.basename(outputPath)}`);
    res.json({ success: true, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[加密错误]', err.message);
    res.status(500).json({ error: '加密失败: ' + err.message });
  }
});

app.post('/api/decrypt', apiLimiter, upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    const password = req.body.password;
    if (!password) return res.status(400).json({ error: '请输入当前密码' });
    if (typeof password !== 'string' || password.length > 128) {
      return res.status(400).json({ error: '密码长度不能超过 128 个字符' });
    }
    // 用 execFile 传 password（独立参数防注入）
    const inputPath = req.file.path;
    const outputPath = path.join(outputDir, `decrypted-${Date.now()}.pdf`);
    await new Promise((resolve, reject) => {
      execFile('qpdf', ['--password=' + password, '--decrypt', inputPath, outputPath], (err, stdout, stderr) => {
        if (err) {
          // 检查密码错误时不要把整个 stderr 返回（可能含路径等敏感信息）
          if (stderr && (stderr.includes('invalid password') || stderr.includes('Wrong password') || stderr.includes('Incorrect password'))) {
            return reject(new Error('密码错误'));
          }
          return reject(new Error('解密失败'));
        }
        resolve();
      });
    });
    scheduleCleanup(inputPath);
    scheduleCleanup(outputPath);
    console.log(`[解密成功] ${req.file.originalname} → ${path.basename(outputPath)}`);
    res.json({ success: true, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[解密错误]', err.message);
    res.status(500).json({ error: '解密失败: ' + err.message });
  }
});

// ============================================================
// API: 添加水印
// ============================================================
// POST /api/watermark - 为 PDF 每页添加文字水印

app.post('/api/watermark', apiLimiter, uploadWatermark.fields([{ name: 'pdf', maxCount: 1 }, { name: 'overlay', maxCount: 1 }]), async (req, res) => {
  try {
    if (!req.files || !req.files.pdf) return res.status(400).json({ error: '请上传 PDF 文件' });
    const inputPath = req.files.pdf[0].path;
    const timestamp = Date.now();
    const baseName = safeName(req.files.pdf[0].originalname.replace(/\.[^.]+$/, ''), 60) || 'watermarked';
    const outputPath = path.join(outputDir, `${baseName}-watermarked-${timestamp}.pdf`);
    
    const { PDFDocument } = require('pdf-lib');
    const pdfBytes = fs.readFileSync(inputPath);
    const doc = await PDFDocument.load(pdfBytes);
    
    if (req.files.overlay && req.files.overlay.length > 0) {
      // 传入了前端生成的水印图片（PNG）
      const overlayBytes = fs.readFileSync(req.files.overlay[0].path);
      const pngImage = await doc.embedPng(overlayBytes);
      const pages = doc.getPages();
      for (const page of pages) {
        const { width, height } = page.getSize();
        page.drawImage(pngImage, {
          x: 0, y: 0, width, height, opacity: 1.0
        });
      }
      fs.unlink(req.files.overlay[0].path, () => {});
    } else {
      // 兼容旧方案：直接在水印PDF上绘制
      // 尝试使用嵌入字体方式
      const { rgb, degrees, StandardFonts } = require('pdf-lib');
      const text = req.body.text;
      if (!text) return res.status(400).json({ error: '请输入水印文字或上传水印图层' });
      const opacity = parseFloat(req.body.opacity) || 0.25;
      const fontSize = parseInt(req.body.fontSize) || 48;
      const color = req.body.color || '#cccccc';
      const rotation = parseInt(req.body.rotation) || -45;
      const hex = color.replace('#', '');
      const r = parseInt(hex.substring(0,2), 16) / 255;
      const g = parseInt(hex.substring(2,4), 16) / 255;
      const b = parseInt(hex.substring(4,6), 16) / 255;
      
      // 尝试注册 fontkit
      let font;
      try {
        const fontkit = require('@pdf-lib/fontkit');
        doc.registerFontkit(fontkit);
        const fontCheckPaths = [
          '/System/Library/Fonts/STHeiti Medium.ttc',
          '/System/Library/Fonts/STHeiti Light.ttc',
          '/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf',
          '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
        ];
        for (const fp of fontCheckPaths) {
          try {
            if (fs.existsSync(fp)) {
              const fr = fs.readFileSync(fp);
              font = await doc.embedFont(fr);
              break;
            }
          } catch (_) {}
        }
      } catch (_) {}
      if (!font) font = await doc.embedFont(StandardFonts.Helvetica);
      
      const pages = doc.getPages();
      const rad = rotation * Math.PI / 180;
      for (const page of pages) {
        const { width, height } = page.getSize();
        const step = fontSize * 3.5;
        for (let i = -Math.ceil(height / step) - 2; i <= Math.ceil(height / step) + 2; i++) {
          for (let j = -Math.ceil(width / step) - 2; j <= Math.ceil(width / step) + 2; j++) {
            const dx = j * step;
            const dy = i * step;
            const rotateX = dx * Math.cos(rad) - dy * Math.sin(rad);
            const rotateY = dx * Math.sin(rad) + dy * Math.cos(rad);
            const cx = width / 2 + rotateX;
            const cy = height / 2 + rotateY;
            page.drawText(text, {
              x: cx - font.widthOfTextAtSize(text, fontSize) / 2,
              y: cy - fontSize * 0.35, size: fontSize,
              color: rgb(r, g, b), opacity: opacity,
              rotate: degrees(rotation), font: font
            });
          }
        }
      }
    }
    
    fs.writeFileSync(outputPath, await doc.save());
    scheduleCleanup(inputPath);
    scheduleCleanup(outputPath);
    console.log(`[水印成功] ${path.basename(outputPath)}`);
    res.json({ success: true, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[水印错误]', err.message);
    res.status(500).json({ error: '添加水印失败: ' + err.message });
  }
});

// ============================================================
// API: 电子签名
// ============================================================
// POST /api/sign - 在 PDF 指定位置嵌入签名图片

app.post('/api/sign', apiLimiter, upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传 PDF 文件' });
    const pageNum = parseInt(req.body.page) || 1;
    const posX = parseFloat(req.body.x) || 100;
    const posY = parseFloat(req.body.y) || 100;
    const sigWidth = parseFloat(req.body.width) || 150;
    // 签名图可以是外部URL传入，或者假设客户端已上传
    const signatureBase64 = req.body.signatureBase64;
    let sigImageBytes = null;
    if (signatureBase64) {
      // 限制 base64 大小：最大 5MB
      if (signatureBase64.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: '签名图片数据过大' });
      }
      sigImageBytes = Buffer.from(signatureBase64, 'base64');
      // 验证解密后的图片大小不超过 10MB
      if (sigImageBytes.length > 10 * 1024 * 1024) {
        return res.status(400).json({ error: '签名图片解码后过大' });
      }
    } else {
      return res.status(400).json({ error: '请上传签名图片' });
    }
    const inputPath = req.file.path;
    const pdfBytes = fs.readFileSync(inputPath);
    const doc = await PDFDocument.load(pdfBytes);
    // 嵌入签名图
    let sigImage;
    if (sigImageBytes[0] === 0x89 && sigImageBytes[1] === 0x50) {
      sigImage = await doc.embedPng(sigImageBytes);
    } else if (sigImageBytes[0] === 0xFF && sigImageBytes[1] === 0xD8) {
      sigImage = await doc.embedJpg(sigImageBytes);
    } else {
      return res.status(400).json({ error: '不支持的签名图片格式，仅支持 PNG/JPG' });
    }
    const pages = doc.getPages();
    const targetPage = pages[Math.min(pageNum - 1, pages.length - 1)];
    const { width: pageW, height: pageH } = targetPage.getSize();
    const aspect = sigImage.width / sigImage.height;
    const drawW = Math.min(sigWidth, pageW * 0.4);
    const drawH = drawW / aspect;
    targetPage.drawImage(sigImage, {
      x: posX,
      y: pageH - posY - drawH,  // 从上往下定位
      width: drawW,
      height: drawH
    });
    const timestamp = Date.now();
    const baseName = safeName(req.file.originalname.replace(/\.[^.]+$/, ''), 60) || 'signed';
    const outputPath = path.join(outputDir, `${baseName}-signed-${timestamp}.pdf`);
    fs.writeFileSync(outputPath, await doc.save());
    scheduleCleanup(inputPath);
    scheduleCleanup(outputPath);
    console.log(`[签名成功] ${req.file.originalname} → ${path.basename(outputPath)}`);
    res.json({ success: true, downloadUrl: `/download/${path.basename(outputPath)}` });
  } catch (err) {
    console.error('[签名错误]', err.message);
    res.status(500).json({ error: '签名失败: ' + err.message });
  }
});

// ============================================================
// 错误处理
// ============================================================
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '文件超出 200MB 限制' });
  if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: '上传字段名错误' });
  if (err.code === 'LIMIT_FILE_COUNT') return res.status(400).json({ error: '文件数量超出限制（最多 20 个）' });
  if (res.headersSent) return next(err);
  console.error('[错误]', err.status, err.message);
  res.status(err.status || 500).json({ error: err.message || '服务器内部错误' });
});

// ============================================================
// 纯前端工具页面路由
// ============================================================
const toolFiles = {
  '/jsonfmt': 'jsonfmt.html',
  '/base64': 'base64.html',
  '/urlencode': 'urlencode.html'
};
Object.entries(toolFiles).forEach(([route, file]) => {
  app.get(route, (req, res) => {
    const filePath = path.join(publicRoot, file);
    if (!fs.existsSync(filePath)) return res.redirect('/');
    let html = fs.readFileSync(filePath, 'utf-8');
    const meta = seoMeta[route] || seoMeta['/'];
    const inject = ['',
      '  <meta name="description" content="' + meta.desc + '" />',
      '  <meta name="keywords" content="' + meta.keywords + '" />',
      '  <meta name="robots" content="index,follow" />',
      '  <link rel="canonical" href="https://' + SITE_DOMAIN + route + '" />',
      '  <meta property="og:title" content="' + meta.title + '" />',
      '  <meta property="og:description" content="' + meta.desc + '" />',
      '  <meta property="og:type" content="website" />',
    ].join('\n');
    html = html.replace('</head>', inject + '\n</head>');
    res.send(html);
  });
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) res.status(404).json({ error: '接口不存在' });
  else res.status(404).sendFile('index.html', { root: publicRoot });
});

// ============================================================
// 启动
// ============================================================
app.listen(PORT, '0.0.0.0', () => {
  const os = require('os');
  const ifaces = os.networkInterfaces();
  let localIP = 'localhost';
  Object.values(ifaces).forEach(iface => {
    iface.forEach(addr => {
      if (addr.family === 'IPv4' && !addr.internal) localIP = addr.address;
    });
  });
  console.log(`🚀 PDF 工具箱已启动`);
  console.log(`   本机:    http://localhost:${PORT}`);
  console.log(`   局域网:  http://${localIP}:${PORT}`);
  console.log(`   功能: 压缩 / 合并 / 拆分 / 转图片 / 格式转换`);
});
