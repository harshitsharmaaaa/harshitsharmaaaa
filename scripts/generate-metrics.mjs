// Generates metrics.svg from GitHub's GraphQL contributionsCollection.
// Native fetch only: no dependencies, no secrets beyond GITHUB_TOKEN.
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const username =
  process.env.GITHUB_USERNAME ||
  process.env.GITHUB_REPOSITORY_OWNER ||
  "harshitsharmaaaa";
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const output = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  process.env.OUTPUT_FILE || "metrics.svg",
);

if (!token) {
  console.error("GITHUB_TOKEN is required (the workflow's built-in token suffices).");
  process.exit(1);
}

const now = new Date();
const year = now.getUTCFullYear();
const from = `${year}-01-01T00:00:00Z`;
const to = now.toISOString();

const query = `query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
    }
  }
}`;

async function fetchContributions() {
  // One retry for transient 5xx / network errors; never overwrite a good
  // SVG with a failure (caller exits non-zero and the old file stays).
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "profile-metrics-generator",
        },
        body: JSON.stringify({ query, variables: { login: username, from, to } }),
        signal: AbortSignal.timeout(30_000),
      });
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining !== null) console.log(`GraphQL rate-limit remaining: ${remaining}`);
      if (res.status === 429 || res.headers.get("retry-after")) {
        throw new Error(`GraphQL rate limited (HTTP ${res.status})`);
      }
      if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
      const json = await res.json();
      if (json.errors?.length) {
        throw new Error(json.errors.map((e) => e.message).join("; "));
      }
      const c = json.data?.user?.contributionsCollection;
      if (!c) throw new Error("Unexpected GraphQL response: no contributionsCollection");
      return {
        commits: c.totalCommitContributions ?? 0,
        pullRequests: c.totalPullRequestContributions ?? 0,
        reviews: c.totalPullRequestReviewContributions ?? 0,
      };
    } catch (err) {
      lastError = err;
      console.error(`Attempt ${attempt} failed: ${err.message}`);
      if (attempt === 2) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw lastError;
}

const esc = (s) =>
  String(s).replace(/[<>&"']/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[ch]));

function renderSvg({ commits, pullRequests, reviews }) {
  const rows = [
    { label: "Commits", value: commits, color: "#2f81f7" },
    { label: "Pull requests", value: pullRequests, color: "#a371f7" },
    { label: "Pull request reviews", value: reviews, color: "#3fb950" },
  ];
  const max = Math.max(...rows.map((r) => r.value), 0);
  const W = 640, H = 172, PAD = 24;
  const barX = PAD + 168, barW = W - barX - 110, barH = 10, rowH = 34, firstY = 76;

  const body = rows
    .map((r, i) => {
      const y = firstY + i * rowH;
      const w = max > 0 ? Math.round((r.value / max) * barW) : 0;
      const zero = r.value === 0;
      const fill = w > 0
        ? `<rect x="${barX}" y="${y}" width="${w}" height="${barH}" rx="5" fill="${r.color}"/>`
        : "";
      const note = zero ? `<tspan class="muted"> · none yet</tspan>` : "";
      return [
        `<text x="${PAD}" y="${y + 11}" class="label">${esc(r.label)}</text>`,
        `<rect x="${barX}" y="${y + 1}" width="${barW}" height="${barH}" rx="5" class="track"/>`,
        fill,
        `<text x="${W - PAD}" y="${y + 11}" text-anchor="end" class="value">${r.value.toLocaleString("en-US")}${note}</text>`,
      ].join("");
    })
    .join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="title desc">
<title id="title">GitHub contributions ${year}: ${commits.toLocaleString("en-US")} commits, ${pullRequests.toLocaleString("en-US")} pull requests, ${reviews.toLocaleString("en-US")} pull request reviews</title>
<desc id="desc">Commits, pull requests and pull request reviews by ${esc(username)} from 1 January to 31 December ${year}.</desc>
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
.title{font-size:16px;font-weight:600;fill:#1f2328}
.sub{font-size:12px;fill:#59636e}
.label{font-size:13px;fill:#1f2328}
.value{font-size:13px;font-weight:600;fill:#1f2328}
.muted{font-weight:400;fill:#59636e}
.track{fill:#eaeef2}
@media (prefers-color-scheme: dark){
.title,.label,.value{fill:#e6edf3}
.sub,.muted{fill:#9198a1}
.track{fill:#21262d}
}
</style>
<rect width="${W}" height="${H}" fill="none"/>
<text x="${PAD}" y="32" class="title">GitHub contributions</text>
<text x="${PAD}" y="54" class="sub">1 Jan – 31 Dec ${year}</text>
${body}
</svg>
`;
}

const data = await fetchContributions();
console.log(`Contributions ${year} for ${username}:`, data);
const svg = renderSvg(data);
// Basic self-check before writing anything.
for (const needle of ["Commits", "Pull requests", "Pull request reviews", "</svg>"]) {
  if (!svg.includes(needle)) {
    console.error(`Generated SVG missing: ${needle}`);
    process.exit(1);
  }
}
await writeFile(output, svg);
console.log(`Wrote ${output}`);
