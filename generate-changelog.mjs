#!/usr/bin/env node
import fetch from "node-fetch";
import minimist from "minimist";
import fs from "fs";

const OWNER = "Azure";
const REPO = "LogicAppsUX";
const GITHUB_API = "https://api.github.com";

const args = minimist(process.argv.slice(2));
const fromTag = args.from;
const toTag = args.to;
const excludeFrom = args["exclude-from"]; // e.g., v5.230.0
const excludeTo = args["exclude-to"]; // e.g., v5.230.12
const outputFile = args.output || args.o || "changelog.html";

if (!fromTag || !toTag) {
  console.error(
    "Usage: node generate-changelog.mjs --from v5.230.12 --to v5.249.0 [--exclude-from v5.230.0 --exclude-to v5.230.12] [--output changelog.html]"
  );
  console.error(
    "\nOptional: Use --exclude-from and --exclude-to to exclude cherry-picked PRs from an earlier range"
  );
  console.error(
    "Optional: Use --output or -o to specify output filename (default: changelog.html)"
  );
  process.exit(1);
}

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN env var is required.");
  process.exit(1);
}

async function gh(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "logicappsux-changelog-script",
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `GitHub API error: ${res.status} ${res.statusText} - ${text}`
    );
  }
  return res.json();
}

// Sleep helper
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Retry helper with exponential backoff
async function ghWithRetry(url, options = {}, maxRetries = 3) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await gh(url, options);
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = Math.min(1000 * Math.pow(2, attempt), 10000); // exponential backoff, max 10s
        console.error(`  Retry ${attempt}/${maxRetries} for ${url} after ${delay}ms...`);
        await sleep(delay);
      }
    }
  }
  throw lastError;
}

// Extract PR numbers from commits
function extractPRNumbers(commits) {
  const prNumbers = new Set();
  const prPattern = /\(#(\d+)\)|\s#(\d+)/g;

  for (const commit of commits) {
    const message = commit.commit.message;
    let match;
    while ((match = prPattern.exec(message)) !== null) {
      const prNum = match[1] || match[2];
      if (prNum) prNumbers.add(parseInt(prNum, 10));
    }
  }

  return prNumbers;
}

// ---- Parsing helpers for PR template ----

function sliceSection(body, header, nextHeaders) {
  const startIdx = body.indexOf(header);
  if (startIdx === -1) return null;
  const after = body.slice(startIdx + header.length);
  let endIdx = after.length;
  for (const h of nextHeaders) {
    const i = after.indexOf(h);
    if (i !== -1 && i < endIdx) endIdx = i;
  }
  return after.slice(0, endIdx).trim();
}

function parseCheckedLine(section) {
  if (!section) return null;
  const lines = section.split("\n");
  const checked = lines.find((l) => l.includes("- [x]") || l.includes("- [X]"));
  if (!checked) return null;
  return checked.replace(/- \[[xX]\]\s*/, "").trim();
}

function parseRisk(section) {
  const val = parseCheckedLine(section);
  if (!val) return "Unknown";
  if (/low/i.test(val)) return "Low";
  if (/medium/i.test(val)) return "Medium";
  if (/high/i.test(val)) return "High";
  return "Unknown";
}

function parseCommitType(section) {
  const val = parseCheckedLine(section);
  return val || null;
}

function parseContributors(section) {
  if (!section) return [];
  const matches = section.match(/@[a-zA-Z0-9_-]+/g);
  return matches ? Array.from(new Set(matches)) : [];
}

function parseWhatWhy(section) {
  if (!section) return null;
  const lines = section
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("<!--"));
  if (!lines.length) return null;
  // Preserve line structure for markdown conversion later
  return lines.join("\n");
}

function markdownToHtml(text) {
  if (!text) return "";

  // Convert inline formatting (after escaping)
  const inlineFormat = (str) => {
    return escapeHtml(str)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  };

  const lines = text.split("\n");
  const result = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();

    // Check for headers, bullet points, or numbered lists
    const headerMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    const bulletMatch = trimmed.match(/^[-*]\s+(.*)$/);
    const numberedMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);

    if (headerMatch) {
      // Close any open list first
      if (inList === "ordered") {
        result.push("</ol>");
        inList = false;
      } else if (inList) {
        result.push("</ul>");
        inList = false;
      }
      const level = Math.min(headerMatch[1].length + 3, 6); // ### becomes h6, ## becomes h5, etc
      result.push(`<h${level} class="desc-heading">${inlineFormat(headerMatch[2])}</h${level}>`);
    } else if (bulletMatch) {
      if (!inList) {
        result.push("<ul>");
        inList = true;
      }
      result.push(`<li>${inlineFormat(bulletMatch[1])}</li>`);
    } else if (numberedMatch) {
      if (!inList) {
        result.push("<ol>");
        inList = "ordered";
      }
      result.push(`<li>${inlineFormat(numberedMatch[2])}</li>`);
    } else {
      // Close any open list
      if (inList === "ordered") {
        result.push("</ol>");
        inList = false;
      } else if (inList) {
        result.push("</ul>");
        inList = false;
      }

      if (trimmed) {
        result.push(`<p>${inlineFormat(trimmed)}</p>`);
      }
    }
  }

  // Close any remaining open list
  if (inList === "ordered") {
    result.push("</ol>");
  } else if (inList) {
    result.push("</ul>");
  }

  return result.join("");
}

function isFileInExcludedArea(f) {
  const lower = f.toLowerCase();
  return (
    lower.includes("datamapper") ||
    lower.includes("data-mapper") ||
    lower.includes("standalone") ||
    lower.includes("stand-alone") ||
    lower.includes("vscode") ||
    lower.includes("vs-code") ||
    lower.includes("chatbot") ||
    lower.includes("chat-bot") ||
    lower.includes("/chat/") ||
    lower.includes("-chat")
  );
}

function isExcludedArea(files) {
  if (files.length === 0) return false;

  // Filter out common non-code files that shouldn't influence the decision
  const codeFiles = files.filter(f => {
    const lower = f.toLowerCase();
    return !lower.endsWith('pnpm-lock.yaml') &&
           !lower.endsWith('package-lock.json') &&
           !lower.endsWith('.gitignore') &&
           !lower.endsWith('.md');
  });

  // If only lock files or config files changed, use all files
  const filesToCheck = codeFiles.length > 0 ? codeFiles : files;

  // Count how many files are in excluded vs included areas
  const excludedCount = filesToCheck.filter(f => isFileInExcludedArea(f)).length;
  const totalCount = filesToCheck.length;

  // Only exclude if ALL code files are in excluded areas
  // This ensures PRs that touch shared code (logic-apps-shared) are included
  return excludedCount === totalCount && totalCount > 0;
}

function detectExperimental(pr, files) {
  const title = (pr.title || "").toLowerCase();

  // Check title for experimental/preview indicators
  if (
    title.includes("designer v2") ||
    title.includes("designer-v2") ||
    title.includes("designerv2") ||
    title.includes("new designer") ||
    title.includes("mcp") ||
    title.includes("(chat)") ||
    title.includes("iframe-app") ||
    title.includes("iframe app") ||
    title.includes("preview") ||
    title.includes("experimental")
  ) {
    return true;
  }

  // Check if files are primarily in experimental areas
  const lower = files.map((f) => f.toLowerCase());
  if (lower.some((f) => f.includes("iframe-app") || f.includes("iframe_app"))) {
    return true;
  }

  return false;
}

function inferArea(files) {
  const lower = files.map((f) => f.toLowerCase());

  // DesignerV2-specific paths
  if (
    lower.some(
      (f) =>
        f.includes("designerv2") ||
        f.includes("designer-v2") ||
        f.includes("designer/v2") ||
        f.includes("/v2/designer")
    )
  ) {
    if (lower.some((f) => f.includes("designer"))) {
      return "Designer/DesignerV2";
    }
    return "DesignerV2";
  }

  // General designer paths
  if (lower.some((f) => f.includes("designer"))) {
    return "Designer";
  }

  if (
    lower.some(
      (f) =>
        f.includes("monitoring") ||
        f.includes("runhistory") ||
        f.includes("run-history")
    )
  ) {
    return "Monitoring";
  }

  if (lower.some((f) => f.includes("portal") || f.includes("blade"))) {
    return "Portal Integration";
  }

  if (lower.some((f) => f.includes("docs") || f.endsWith(".md"))) {
    return "Docs";
  }

  return "General";
}
// ---- HTML generation ----

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderHtml(prsByRisk, fromTag, toTag, excludedCount = 0) {
  const lowCount = prsByRisk.Low.length;
  const medCount = prsByRisk.Medium.length;
  const highCount = prsByRisk.High.length;

  const renderPrList = (list) => {
    return list
      .map((pr) => {
        const {
          number,
          html_url,
          title,
          user,
          merged_at,
          description,
          area,
          experimental,
        } = pr;
        const author = user?.login || "unknown";
        const mergedDate = merged_at ? merged_at.slice(0, 10) : "";

        const expBlock = experimental
          ? `
              <div class="experimental">
                <span class="experimental-label">Preview / New Feature Work</span>
                <span class="experimental-desc">
                  DesignerV2 or MCP feature-related changes; out of scope for current review but included for visibility.
                </span>
              </div>`
          : "";

        return `
          <li class="pr-item">
            <div class="pr-main">
              <div class="pr-title-row">
                <span class="pr-title">
                  ${escapeHtml(title || "")}
                </span>
                <span class="pr-number">
                  <a href="${html_url}" target="_blank">
                    #${number}
                  </a>
                </span>
              </div>
              <div class="pr-meta">
                <span>Author: <strong>${escapeHtml(author)}</strong></span>
                <span>-</span>
                <span>Merged: ${escapeHtml(mergedDate)}</span>
              </div>
              <div class="pr-description">
                ${markdownToHtml(description || "")}
              </div>
              ${expBlock}
            </div>

            <div class="pr-side">
              <div class="chip">
                <span class="chip-label">Area</span>
                <span class="chip-value">${escapeHtml(
                  area || "Unspecified"
                )}</span>
              </div>
            </div>
          </li>`;
      })
      .join("\n");
  };

  const excludedNote =
    excludedCount > 0
      ? `<span>${excludedCount} cherry-picked PR${
          excludedCount === 1 ? "" : "s"
        } excluded.</span>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Azure Logic Apps UX Changelog: ${escapeHtml(fromTag)} → ${escapeHtml(
    toTag
  )}</title>
  <style>
    :root {
      --bg: #f7f9fc;
      --bg-panel: #ffffff;
      --border-subtle: #d0d7de;
      --text-main: #111827;
      --text-muted: #4b5563;
      --text-soft: #6b7280;
      --accent-low: #059669;
      --accent-medium: #d97706;
      --accent-high: #b91c1c;
      --accent-experimental-bg: #fff7ed;
      --accent-experimental-border: #fdba74;
      --accent-experimental-text: #9a3412;
      --link: #2563eb;
      --link-hover: #1d4ed8;
      --chip-bg: #e5e7eb;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 32px 16px;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text-main);
    }

    .changelog-container {
      max-width: 1100px;
      margin: 0 auto;
    }

    .changelog-header { margin-bottom: 24px; }

    .changelog-title {
      font-size: 1.75rem;
      margin: 0 0 4px;
      font-weight: 650;
      letter-spacing: -0.01em;
    }

    .changelog-subtitle {
      margin: 0;
      font-size: 0.95rem;
      color: var(--text-soft);
    }

    .meta-row {
      margin-top: 10px;
      font-size: 0.9rem;
      color: var(--text-muted);
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }

    .meta-row span { white-space: nowrap; }

    .risk-section {
      margin-bottom: 18px;
      border-radius: 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      overflow: hidden;
      box-shadow: 0 4px 10px rgba(15, 23, 42, 0.04);
    }

    .risk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      cursor: pointer;
      user-select: none;
    }

    .risk-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .risk-title {
      font-size: 1.05rem;
      font-weight: 600;
    }

    .risk-count {
      font-size: 0.85rem;
      color: var(--text-soft);
      background: var(--chip-bg);
      border-radius: 999px;
      padding: 2px 9px;
    }

    .risk-indicator {
      width: 9px;
      height: 24px;
      border-radius: 999px;
    }

    .risk-low .risk-indicator { background: var(--accent-low); }
    .risk-medium .risk-indicator { background: var(--accent-medium); }
    .risk-high .risk-indicator { background: var(--accent-high); }

    .chevron {
      transition: transform 0.18s ease-out;
      color: var(--text-soft);
      font-size: 0.9rem;
    }

    .risk-section.collapsed .chevron {
      transform: rotate(-90deg);
    }

    .risk-body {
      border-top: 1px solid var(--border-subtle);
      padding: 6px 16px 14px;
    }

    .risk-section.collapsed .risk-body { display: none; }

    .pr-list {
      list-style: none;
      margin: 0;
      padding: 0;
    }

    .pr-item {
      padding: 10px 0;
      border-bottom: 1px solid #edf0f4;
      display: grid;
      grid-template-columns: minmax(0, 3fr) minmax(0, 0.9fr); /* wider main, narrower side */
      gap: 4px 16px;
      align-items: flex-start;
    }

    .pr-item:last-child {
      border-bottom: none;
      padding-bottom: 4px;
    }

    .pr-main { min-width: 0; }

    .pr-title-row {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 2px;
    }

    .pr-title {
      font-weight: 550;
      font-size: 0.96rem;
      margin-right: 4px;
      word-break: break-word;
    }

    .pr-number a {
      font-size: 0.85rem;
      text-decoration: none;
      color: var(--link);
    }

    .pr-number a:hover {
      text-decoration: underline;
      color: var(--link-hover);
    }

    .pr-meta {
      font-size: 0.8rem;
      color: var(--text-soft);
      margin-bottom: 4px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .pr-meta span { white-space: nowrap; }

    .pr-description {
      font-size: 0.86rem;
      color: var(--text-muted);
      margin-top: 2px;
    }

    .pr-description p {
      margin: 0 0 4px 0;
    }

    .pr-description ul,
    .pr-description ol {
      margin: 4px 0;
      padding-left: 20px;
    }

    .pr-description li {
      margin: 2px 0;
    }

    .pr-description code {
      background: #f1f5f9;
      padding: 1px 4px;
      border-radius: 3px;
      font-family: ui-monospace, monospace;
      font-size: 0.82rem;
    }

    .pr-description .desc-heading {
      font-size: 0.84rem;
      font-weight: 600;
      margin: 8px 0 4px 0;
      color: var(--text-main);
    }

    .pr-description strong {
      font-weight: 600;
    }

    .pr-side {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }

    .chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      background: #eef2ff;
      border: 1px solid #c7d2fe;
      font-size: 0.75rem;
      color: #3730a3;
      white-space: nowrap;
    }

    .chip-label {
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.02em;
      font-size: 0.7rem;
    }

    .chip-value { font-weight: 500; }

    .experimental {
      border-radius: 7px;
      border: 1px dashed var(--accent-experimental-border);
      background: var(--accent-experimental-bg);
      padding: 6px 8px;
      margin-top: 4px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .experimental-label {
      font-size: 0.74rem;
      font-weight: 700;
      text-transform: uppercase;
      color: var(--accent-experimental-text);
      letter-spacing: 0.06em;
    }

    .experimental-desc {
      font-size: 0.8rem;
      color: var(--accent-experimental-text);
    }

    .changelog-footer {
      margin-top: 26px;
      padding-top: 12px;
      border-top: 1px solid var(--border-subtle);
      font-size: 0.85rem;
      color: var(--text-soft);
      display: flex;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .changelog-footer a {
      color: var(--link);
      text-decoration: none;
    }

    .changelog-footer a:hover {
      text-decoration: underline;
      color: var(--link-hover);
    }

    @media (max-width: 768px) {
      body { padding: 20px 12px; }
      .pr-item { grid-template-columns: minmax(0, 1fr); }
      .changelog-footer {
        flex-direction: column;
        align-items: flex-start;
      }
    }
  </style>
</head>
<body>
  <div class="changelog-container">
    <header class="changelog-header">
      <h1 class="changelog-title">Azure Logic Apps UX - Changelog</h1>
      <p class="changelog-subtitle">
        Release comparison:
        <strong>${escapeHtml(fromTag)}</strong> -> <strong>${escapeHtml(
    toTag
  )}</strong>
      </p>
      <div class="meta-row">
        <span>Scope: Platform UX changes excluding Data Mapper, Standalone, VS Code, and Chatbot (separate libraries, non-portal).</span>
        <span>DesignerV2 &amp; MCP feature work is flagged as
          <strong>"Preview / New Feature Work"</strong>.
        </span>
        ${excludedNote}
      </div>
    </header>

    <section class="risk-section risk-low" data-risk="low">
      <div class="risk-header">
        <div class="risk-header-left">
          <div class="risk-indicator"></div>
          <span class="risk-title">Low Risk</span>
          <span class="risk-count">${lowCount} PR${
    lowCount === 1 ? "" : "s"
  }</span>
        </div>
        <span class="chevron">-</span>
      </div>
      <div class="risk-body">
        <ul class="pr-list">
${renderPrList(prsByRisk.Low)}
        </ul>
      </div>
    </section>

    <section class="risk-section risk-medium collapsed" data-risk="medium">
      <div class="risk-header">
        <div class="risk-header-left">
          <div class="risk-indicator"></div>
          <span class="risk-title">Medium Risk</span>
          <span class="risk-count">${medCount} PR${
    medCount === 1 ? "" : "s"
  }</span>
        </div>
        <span class="chevron">-</span>
      </div>
      <div class="risk-body">
        <ul class="pr-list">
${renderPrList(prsByRisk.Medium)}
        </ul>
      </div>
    </section>

    <section class="risk-section risk-high collapsed" data-risk="high">
      <div class="risk-header">
        <div class="risk-header-left">
          <div class="risk-indicator"></div>
          <span class="risk-title">High Risk</span>
          <span class="risk-count">${highCount} PR${
    highCount === 1 ? "" : "s"
  }</span>
        </div>
        <span class="chevron">-</span>
      </div>
      <div class="risk-body">
        <ul class="pr-list">
${renderPrList(prsByRisk.High)}
        </ul>
      </div>
    </section>

    <footer class="changelog-footer">
      <div>
        This view focuses on UX changes between
        <strong>${escapeHtml(fromTag)}</strong> and <strong>${escapeHtml(
    toTag
  )}</strong>,
        grouped by assessed implementation risk. Data Mapper, Standalone, VS Code,
        and Chatbot changes are intentionally excluded (separate libraries, non-portal).
      </div>
      <div>
        Full PR history:
        <a
          href="https://github.com/${OWNER}/${REPO}/pulls?q=is%3Apr+is%3Amerged+base%3Amain"
          target="_blank"
        >
          View all merged pull requests on GitHub
        </a>
      </div>
    </footer>
  </div>

  <script>
    document.querySelectorAll(".risk-section").forEach(function (section) {
      var header = section.querySelector(".risk-header");
      header.addEventListener("click", function () {
        section.classList.toggle("collapsed");
      });
    });

    document
      .querySelectorAll(".risk-section")
      .forEach(function (section) {
        var risk = section.getAttribute("data-risk");
        if (risk === "low") {
          section.classList.remove("collapsed");
        } else {
          section.classList.add("collapsed");
        }
      });
  </script>
</body>
</html>`;
}

// ---- Main ----

(async () => {
  try {
    // Step 1: Get excluded PR numbers if specified
    let excludedPRs = new Set();
    if (excludeFrom && excludeTo) {
      console.error(
        `Finding cherry-picked PRs between ${excludeFrom} and ${excludeTo}...`
      );

      const excludeComparison = await gh(
        `${GITHUB_API}/repos/${OWNER}/${REPO}/compare/${encodeURIComponent(
          excludeFrom
        )}...${encodeURIComponent(excludeTo)}`
      );

      const excludeCommits = excludeComparison.commits || [];
      console.error(
        `Found ${excludeCommits.length} commits in cherry-pick range`
      );

      excludedPRs = extractPRNumbers(excludeCommits);
      console.error(
        `Identified ${excludedPRs.size} PRs to exclude from main changelog`
      );
    }

    // Step 2: Get the main comparison
    console.error(`Comparing commits between ${fromTag} and ${toTag}...`);

    const comparison = await gh(
      `${GITHUB_API}/repos/${OWNER}/${REPO}/compare/${encodeURIComponent(
        fromTag
      )}...${encodeURIComponent(toTag)}`
    );

    const commits = comparison.commits || [];
    console.error(`Found ${commits.length} commits between tags`);

    // Extract PR numbers from commit messages
    const allPRNumbers = extractPRNumbers(commits);
    console.error(`Found ${allPRNumbers.size} unique PR references`);

    // Filter out excluded PRs
    const prNumbers = new Set(
      [...allPRNumbers].filter((num) => !excludedPRs.has(num))
    );
    console.error(
      `After filtering: ${prNumbers.size} PRs (${
        allPRNumbers.size - prNumbers.size
      } excluded)`
    );

    // Fetch full PR details for each PR number
    const prs = [];
    const skippedPRs = { notMerged: [], excludedArea: [], failed: [] };
    const prNumbersArray = [...prNumbers];
    const totalPRs = prNumbersArray.length;

    for (let i = 0; i < totalPRs; i++) {
      const number = prNumbersArray[i];
      const progress = `[${i + 1}/${totalPRs}]`;

      try {
        console.error(`${progress} Fetching PR #${number}...`);

        const pr = await ghWithRetry(
          `${GITHUB_API}/repos/${OWNER}/${REPO}/pulls/${number}`
        );

        if (!pr.merged_at) {
          console.error(`${progress} PR #${number} skipped: not merged`);
          skippedPRs.notMerged.push(number);
          continue;
        }

        await sleep(300); // delay between API calls

        const filesData = await ghWithRetry(
          `${GITHUB_API}/repos/${OWNER}/${REPO}/pulls/${number}/files?per_page=100`
        );
        const fileNames = filesData.map((f) => f.filename);

        if (isExcludedArea(fileNames)) {
          console.error(`${progress} PR #${number} skipped: excluded area (DataMapper/Standalone/VSCode/Chatbot)`);
          skippedPRs.excludedArea.push(number);
          continue;
        }

        const body = pr.body || "";

        const commitTypeSection = sliceSection(body, "## Commit Type", [
          "## Risk Level",
          "## What & Why",
          "## Impact of Change",
          "## Test Plan",
          "## Contributors",
          "## Screenshots",
          "## Screenshots/Videos",
        ]);
        const riskSection = sliceSection(body, "## Risk Level", [
          "## What & Why",
          "## Impact of Change",
          "## Test Plan",
          "## Contributors",
          "## Screenshots",
          "## Screenshots/Videos",
        ]);
        const whatWhySection = sliceSection(body, "## What & Why", [
          "## Impact of Change",
          "## Test Plan",
          "## Contributors",
          "## Screenshots",
          "## Screenshots/Videos",
        ]);
        const contributorsSection = sliceSection(body, "## Contributors", [
          "## Screenshots",
          "## Screenshots/Videos",
        ]);

        const risk = parseRisk(riskSection);
        const description = parseWhatWhy(whatWhySection) || pr.title || "";
        const area = inferArea(fileNames);
        const experimental = detectExperimental(pr, fileNames);
        const contributors = parseContributors(contributorsSection);
        const commitType = parseCommitType(commitTypeSection);

        // Skip ci and chore PRs - check both commit type field and title prefix
        const titleLower = (pr.title || "").toLowerCase();
        const isChoreOrCi =
          (commitType && /^(ci|chore)/i.test(commitType)) ||
          titleLower.startsWith("chore:") ||
          titleLower.startsWith("chore(") ||
          titleLower.startsWith("ci:") ||
          titleLower.startsWith("ci(");

        if (isChoreOrCi) {
          console.error(`${progress} PR #${number} skipped: ci/chore commit type`);
          skippedPRs.ciChore = skippedPRs.ciChore || [];
          skippedPRs.ciChore.push(number);
          continue;
        }

        // Skip LEGO localization PRs
        const isLego =
          titleLower.startsWith("lego:") ||
          titleLower.includes("users/loc/juno/");

        if (isLego) {
          console.error(`${progress} PR #${number} skipped: LEGO localization`);
          skippedPRs.lego = skippedPRs.lego || [];
          skippedPRs.lego.push(number);
          continue;
        }

        prs.push({
          ...pr,
          risk,
          description,
          area,
          experimental,
          contributors,
          commitType,
        });

        console.error(`${progress} PR #${number} processed: ${risk} risk, ${area}`);
        await sleep(300); // delay between PRs to be friendly to rate limits
      } catch (err) {
        console.error(`${progress} ERROR: Could not fetch PR #${number}: ${err.message}`);
        skippedPRs.failed.push({ number, error: err.message });
      }
    }

    // Summary of skipped PRs
    if (skippedPRs.notMerged.length > 0) {
      console.error(`\n📋 PRs skipped (not merged): ${skippedPRs.notMerged.join(', ')}`);
    }
    if (skippedPRs.excludedArea.length > 0) {
      console.error(`📋 PRs skipped (excluded area): ${skippedPRs.excludedArea.join(', ')}`);
    }
    if (skippedPRs.ciChore && skippedPRs.ciChore.length > 0) {
      console.error(`📋 PRs skipped (ci/chore): ${skippedPRs.ciChore.join(', ')}`);
    }
    if (skippedPRs.lego && skippedPRs.lego.length > 0) {
      console.error(`📋 PRs skipped (LEGO localization): ${skippedPRs.lego.join(', ')}`);
    }
    if (skippedPRs.failed.length > 0) {
      console.error(`\n❌ PRs that failed to fetch:`);
      for (const { number, error } of skippedPRs.failed) {
        console.error(`   PR #${number}: ${error}`);
      }
    }

    console.error(`Successfully processed ${prs.length} PRs`);

    const byRisk = {
      Low: [],
      Medium: [],
      High: [],
    };

    for (const pr of prs) {
      if (pr.risk === "High") byRisk.High.push(pr);
      else if (pr.risk === "Medium") byRisk.Medium.push(pr);
      else byRisk.Low.push(pr); // Unknown → Low by default
    }

    const html = renderHtml(byRisk, fromTag, toTag, excludedPRs.size);

    // Write to file
    fs.writeFileSync(outputFile, html, "utf8");
    console.error(`\n✅ Changelog generated successfully!`);
    console.error(`📄 Output file: ${outputFile}`);
    console.error(
      `📊 Total PRs: ${prs.length} (${byRisk.Low.length} Low, ${byRisk.Medium.length} Medium, ${byRisk.High.length} High)`
    );
    if (excludedPRs.size > 0) {
      console.error(`🚫 Excluded cherry-picks: ${excludedPRs.size}`);
    }
  } catch (err) {
    console.error("Failed to generate changelog:", err);
    process.exit(1);
  }
})();
