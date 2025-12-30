#!/usr/bin/env node
const { Server } = require("@modelcontextprotocol/sdk/server");
const {
  StdioServerTransport,
} = require("@modelcontextprotocol/sdk/server/stdio.js");
const {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");
const axios = require("axios");
const cheerio = require("cheerio");
const puppeteer = require("puppeteer-core");

// 工具定义
const tools = {
  fetchHtml: {
    description: "获取网页HTML内容",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "网页URL",
        },
        method: {
          type: "string",
          enum: ["GET", "POST"],
          default: "GET",
        },
        headers: {
          type: "object",
          description: "自定义请求头",
        },
        timeout: {
          type: "number",
          description: "超时时间（毫秒）",
          default: 10000,
        },
      },
      required: ["url"],
    },
  },

  scrapeStatic: {
    description: "抓取静态网页内容",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "网页URL",
        },
        selector: {
          type: "string",
          description: "CSS选择器",
        },
        attribute: {
          type: "string",
          description: "要提取的属性（如href, src），留空则提取文本",
        },
        extract: {
          type: "string",
          enum: ["text", "html", "all"],
          default: "text",
        },
      },
      required: ["url"],
    },
  },

  scrapeDynamic: {
    description: "抓取动态渲染的网页（SPA）",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "网页URL",
        },
        waitForSelector: {
          type: "string",
          description: "等待的元素选择器",
        },
        waitForXPath: {
          type: "string",
          description: "等待的XPath",
        },
        waitForFunction: {
          type: "string",
          description: "等待的JavaScript函数",
        },
        waitTimeout: {
          type: "number",
          description: "等待超时（毫秒）",
          default: 10000,
        },
        executeScript: {
          type: "string",
          description: "页面加载后执行的JavaScript",
        },
        chromeExecutablePath: {
          type: "string",
          description: "Chrome浏览器可执行文件路径",
        },
        scroll: {
          type: "boolean",
          description: "是否滚动到底部",
          default: false,
        },
        screenshot: {
          type: "boolean",
          description: "是否截图",
          default: false,
        },
      },
      required: ["url"],
    },
  },

  extractData: {
    description: "从HTML中提取结构化数据",
    inputSchema: {
      type: "object",
      properties: {
        html: {
          type: "string",
          description: "HTML内容",
        },
        selectors: {
          type: "object",
          description: "选择器映射，如 {title: 'h1', content: '.article'}",
        },
        xpaths: {
          type: "object",
          description: "XPath映射",
        },
        jsonLd: {
          type: "boolean",
          description: "是否提取JSON-LD数据",
          default: true,
        },
        metadata: {
          type: "boolean",
          description: "是否提取元数据",
          default: true,
        },
      },
      required: ["html"],
    },
  },

  scrapeMultiple: {
    description: "批量抓取多个页面",
    inputSchema: {
      type: "object",
      properties: {
        urls: {
          type: "array",
          items: { type: "string" },
          description: "URL列表",
        },
        concurrency: {
          type: "number",
          minimum: 1,
          maximum: 10,
          default: 3,
        },
        strategy: {
          type: "string",
          enum: ["static", "dynamic"],
          default: "static",
        },
        chromeExecutablePath: {
          type: "string",
          description: "Chrome浏览器可执行文件路径",
        },
      },
      required: ["urls"],
    },
  },

  scrapeApi: {
    description: "抓取API数据",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "API端点URL",
        },
        method: {
          type: "string",
          enum: ["GET", "POST", "PUT", "DELETE"],
          default: "GET",
        },
        headers: {
          type: "object",
          description: "请求头",
        },
        body: {
          type: "object",
          description: "请求体（JSON）",
        },
        params: {
          type: "object",
          description: "查询参数",
        },
      },
      required: ["url"],
    },
  },

  monitorChanges: {
    description: "监控网页变化",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "监控的URL",
        },
        selector: {
          type: "string",
          description: "监控的选择器",
        },
        interval: {
          type: "number",
          description: "检查间隔（分钟）",
          default: 5,
        },
        previousContent: {
          type: "string",
          description: "之前的内容（用于比较）",
        },
      },
      required: ["url"],
    },
  },
};

const server = new Server(
  {
    name: "html2text-mcp-server",
    version: "1.0.0",
    description: "网页抓取和内容提取服务",
    author: "Web Scraper Team",
  },
  {
    capabilities: {
      tools,
    },

    options: {
      configurable: true,
      optionsSchema: {
        type: "object",
        properties: {
          headless: {
            type: "boolean",
            description: "是否使用无头模式",
            default: true,
          },
          timeout: {
            type: "number",
            description: "超时时间（毫秒）",
            default: 30000,
          },
          userAgent: {
            type: "string",
            description: "User-Agent 字符串",
          },
          chromeExecutablePath: {
            type: "string",
            description: "Chrome浏览器可执行文件路径",
          },
        },
      },
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: Object.keys(tools).map((key) => ({ ...tools[key], name: key })),
}));

// 存储浏览器实例
let browser = null;

// 初始化浏览器
async function initBrowser(options = {}) {
  if (!browser) {
    browser = await puppeteer.launch({
      executablePath:
        options.chromeExecutablePath ||
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      headless: options.headless !== false ? "new" : false,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
  }
  return browser;
}

// 工具处理器
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "fetchHtml":
        return await handleFetchHtml(args);

      case "scrapeStatic":
        return await handleScrapeStatic(args);

      case "scrapeDynamic":
        return await handleScrapeDynamic(args);

      case "extractData":
        return await handleExtractData(args);

      case "scrapeMultiple":
        return await handleScrapeMultiple(args);

      case "scrapeApi":
        return await handleScrapeApi(args);

      case "monitorChanges":
        return await handleMonitorChanges(args);

      default:
        throw new Error(`未知的工具: ${name}`);
    }
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: `抓取失败: ${error.message}\n${error.stack}`,
        },
      ],
    };
  }
});

// 具体实现函数
async function handleFetchHtml(args) {
  const response = await axios({
    url: args.url,
    method: args.method || "GET",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      ...args.headers,
    },
    timeout: args.timeout || 10000,
  });

  return {
    content: [
      {
        type: "text",
        text: `${response.data}`,
      },
    ],
  };
}

async function handleScrapeStatic(args) {
  const response = await axios.get(args.url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
  });

  const $ = cheerio.load(response.data);
  let result = "";

  if (args.selector) {
    if (args.attribute) {
      result = $(args.selector)
        .map((i, el) => $(el).attr(args.attribute))
        .get()
        .join("\n");
    } else {
      switch (args.extract) {
        case "html":
          result = $(args.selector).html();
          break;
        case "all":
          const elements = [];
          $(args.selector).each((i, el) => {
            elements.push({
              text: $(el).text().trim(),
              html: $(el).html(),
              attributes: el.attribs,
            });
          });
          result = JSON.stringify(elements, null, 2);
          break;
        default:
          result = $(args.selector).text().trim();
      }
    }
  } else {
    result = $("body").text().trim();
  }

  return {
    content: [
      {
        type: "text",
        text: `${result}`,
      },
    ],
  };
}

async function handleScrapeDynamic(args) {
  const browser = await initBrowser({
    chromeExecutablePath: args.chromeExecutablePath,
  });
  const page = await browser.newPage();

  try {
    // 设置 User-Agent
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
    );

    await page.goto(args.url, {
      waitUntil: "networkidle2",
      timeout: args.waitTimeout || 10000,
    });

    // 等待条件
    if (args.waitForSelector) {
      await page.waitForSelector(args.waitForSelector, {
        timeout: args.waitTimeout,
      });
    }
    if (args.waitForXPath) {
      await page.waitForXPath(args.waitForXPath, { timeout: args.waitTimeout });
    }
    if (args.waitForFunction) {
      await page.waitForFunction(args.waitForFunction, {
        timeout: args.waitTimeout,
      });
    }

    // 执行脚本
    if (args.executeScript) {
      await page.evaluate(args.executeScript);
    }

    // 滚动
    if (args.scroll) {
      await page.evaluate(async () => {
        await new Promise((resolve) => {
          let totalHeight = 0;
          const distance = 100;
          const timer = setInterval(() => {
            const scrollHeight = document.body.scrollHeight;
            window.scrollBy(0, distance);
            totalHeight += distance;

            if (totalHeight >= scrollHeight) {
              clearInterval(timer);
              resolve();
            }
          }, 100);
        });
      });
    }

    // 获取内容
    const content = await page.content();
    const text = await page.evaluate(() => document.body.innerText);

    let result = {
      url: args.url,
      title: await page.title(),
      contentLength: content.length,
      textPreview: text,
    };

    // 截图
    if (args.screenshot) {
      const screenshot = await page.screenshot({ encoding: "base64" });
      result.screenshot = `data:image/png;base64,${screenshot}`;
    }

    await page.close();

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function handleExtractData(args) {
  const $ = cheerio.load(args.html);
  const result = {};

  // 提取选择器内容
  if (args.selectors) {
    for (const [key, selector] of Object.entries(args.selectors)) {
      result[key] = $(selector).text().trim();
    }
  }

  // 提取XPath内容（简化版）
  if (args.xpaths) {
    // 这里可以使用 xpath 库进行更复杂的提取
    for (const [key, xpath] of Object.entries(args.xpaths)) {
      // 简化处理，实际应使用 xpath 库
      result[`xpath_${key}`] = `XPath提取: ${xpath}`;
    }
  }

  // 提取 JSON-LD
  if (args.jsonLd) {
    const jsonLdScripts = $('script[type="application/ld+json"]');
    const jsonLdData = [];
    jsonLdScripts.each((i, el) => {
      try {
        const data = JSON.parse($(el).html());
        jsonLdData.push(data);
      } catch (e) {
        // 忽略解析错误
      }
    });
    if (jsonLdData.length > 0) {
      result.jsonLd = jsonLdData;
    }
  }

  // 提取元数据
  if (args.metadata) {
    result.metadata = {
      title: $("title").text().trim(),
      description: $('meta[name="description"]').attr("content"),
      keywords: $('meta[name="keywords"]').attr("content"),
      ogTitle: $('meta[property="og:title"]').attr("content"),
      ogDescription: $('meta[property="og:description"]').attr("content"),
      ogImage: $('meta[property="og:image"]').attr("content"),
      canonical: $('link[rel="canonical"]').attr("href"),
    };
  }

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result, null, 2),
      },
    ],
  };
}

async function handleScrapeMultiple(args) {
  const results = [];
  const urls = args.urls;
  const concurrency = args.concurrency || 3;

  // 分批处理
  for (let i = 0; i < urls.length; i += concurrency) {
    const batch = urls.slice(i, i + concurrency);
    const batchPromises = batch.map((url) =>
      args.strategy === "dynamic"
        ? scrapeDynamicPage(url, args)
        : scrapeStaticPage(url, args)
    );

    const batchResults = await Promise.allSettled(batchPromises);
    batchResults.forEach((result, index) => {
      if (result.status === "fulfilled") {
        results.push({
          url: batch[index],
          success: true,
          data: result.value,
        });
      } else {
        results.push({
          url: batch[index],
          success: false,
          error: result.reason.message,
        });
      }
    });
  }

  return {
    content: [
      {
        type: "text",
        text: `批量抓取完成，共 ${urls.length} 个URL\n成功: ${
          results.filter((r) => r.success).length
        }\n失败: ${
          results.filter((r) => !r.success).length
        }\n\n详细结果:\n${JSON.stringify(results, null, 2)}`,
      },
    ],
  };
}

async function handleScrapeApi(args) {
  const response = await axios({
    url: args.url,
    method: args.method || "GET",
    headers: args.headers || {},
    params: args.params || {},
    data: args.body,
    timeout: 30000,
  });

  return {
    content: [
      {
        type: "text",
        text: `${JSON.stringify(response.data)}`,
      },
    ],
  };
}

async function handleMonitorChanges(args) {
  // 这里实现变化监控逻辑
  // 实际应用中应该使用数据库存储之前的内容

  const currentContent = await scrapeStaticPage(args.url, {
    selector: args.selector,
  });
  const hasChanged =
    !args.previousContent || currentContent !== args.previousContent;

  return {
    content: [
      {
        type: "text",
        text: `变化监控结果:\nURL: ${args.url}\n是否有变化: ${
          hasChanged ? "是" : "否"
        }\n上次检查: ${
          args.previousContent ? "有记录" : "无记录"
        }\n建议检查间隔: ${args.interval}分钟`,
      },
    ],
  };
}

// 辅助函数
async function scrapeStaticPage(url, options = {}) {
  const response = await axios.get(url);
  if (options.selector) {
    const $ = cheerio.load(response.data);
    return $(options.selector).text().trim();
  }
  return response.data;
}

async function scrapeDynamicPage(url, options = {}) {
  const browser = await initBrowser({
    chromeExecutablePath: options.chromeExecutablePath,
  });
  const page = await browser.newPage();

  await page.goto(url, { waitUntil: "networkidle2" });
  if (options.waitForSelector) {
    await page.waitForSelector(options.waitForSelector);
  }

  const content = await page.content();
  await page.close();

  return content;
}

// 启动服务器
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // 监听关闭事件，清理浏览器
  process.on("SIGINT", async () => {
    if (browser) {
      await browser.close();
    }
    process.exit(0);
  });

  console.error("网页抓取 MCP 服务器已启动");
}

main().catch(console.error);
