// Generates assets/activity-graph.svg: an animated neon chart of recent contributions.
// Usage: node scripts/activity-graph.mjs <username> [days]
// Uses the GraphQL API when GITHUB_TOKEN is set, otherwise the public contributions page.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const USER = process.argv[2] || process.env.USERNAME;
const DAYS = Number(process.argv[3] || 90);
if (!USER) throw new Error("username required");
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "activity-graph.svg");

async function fetchGraphQL() {
  const query = `query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{
    weeks{contributionDays{date contributionCount}}}}}}`;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${process.env.GITHUB_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { login: USER } }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(`GraphQL failed: ${JSON.stringify(json.errors || json)}`);
  return json.data.user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }));
}

async function fetchHtml() {
  const res = await fetch(`https://github.com/users/${USER}/contributions`);
  if (!res.ok) throw new Error(`contributions page: HTTP ${res.status}`);
  const html = await res.text();
  const dates = new Map();
  for (const m of html.matchAll(/data-date="(\d{4}-\d\d-\d\d)" id="([^"]+)"/g)) dates.set(m[2], m[1]);
  const days = [];
  for (const m of html.matchAll(/for="([^"]+)"[^>]*>(No|\d+) contributions? on/g)) {
    if (dates.has(m[1])) days.push({ date: dates.get(m[1]), count: m[2] === "No" ? 0 : Number(m[2]) });
  }
  if (!days.length) throw new Error("could not parse contributions page");
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

const today = new Date().toISOString().slice(0, 10);
const all = (process.env.GITHUB_TOKEN ? await fetchGraphQL() : await fetchHtml()).filter((d) => d.date <= today);
const days = all.slice(-DAYS);

// ---- stats ----
const total = days.reduce((s, d) => s + d.count, 0);
const peak = days.reduce((a, b) => (b.count >= a.count ? b : a));
const activeDays = days.filter((d) => d.count > 0).length;
let streak = 0;
for (let i = all.length - 1; i >= 0; i--) {
  if (all[i].count > 0) streak++;
  else if (i !== all.length - 1) break; // an empty today doesn't break the streak
}

// ---- geometry ----
const W = 1000, H = 380;
const L = 56, R = 32, T = 110, B = 54;
const cw = W - L - R, ch = H - T - B, base = T + ch;
// smallest "nice" step giving at most 4 bands, plus one band of headroom above the peak
const yStep = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => s * 4 >= Math.max(1, peak.count)) ?? 1000;
const yMax = (Math.floor(peak.count / yStep) + 1) * yStep;
const x = (i) => L + (i / (days.length - 1)) * cw;
const y = (v) => base - (v / yMax) * ch;
const pts = days.map((d, i) => [x(i), y(d.count)]);

// Catmull-Rom -> cubic Bezier, control points clamped inside the chart
function smooth(p) {
  const clampY = (v) => Math.min(base, Math.max(T, v));
  let d = `M${p[0][0].toFixed(1)},${p[0][1].toFixed(1)}`;
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[i - 1] || p[i], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2] || p2;
    const t = 0.18;
    const c1 = [p1[0] + (p2[0] - p0[0]) * t, clampY(p1[1] + (p2[1] - p0[1]) * t)];
    const c2 = [p2[0] - (p3[0] - p1[0]) * t, clampY(p2[1] - (p3[1] - p1[1]) * t)];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}
const line = smooth(pts);
const area = `${line} L${x(days.length - 1).toFixed(1)},${base} L${L},${base} Z`;

const fmt = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const gridLines = [];
for (let v = 0; v <= yMax; v += yStep) {
  gridLines.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/>`
    + `<text x="${L - 12}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}</text>`);
}
const monthTicks = days
  .map((d, i) => ({ d, i }))
  .filter(({ d, i }) => d.date.endsWith("-01") || i === 0)
  .filter(({ i }, k, arr) => k === 0 ? arr.length < 2 || arr[1].i - i > 8 : true)
  .map(({ d, i }) => `<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${base}" class="vgrid"/>`
    + `<text x="${x(i)}" y="${base + 24}" class="axis" text-anchor="middle">${fmt(d.date).toUpperCase()}</text>`);

const bw = Math.max(2, cw / days.length - 3);
const bars = days.map((d, i) => d.count
  ? `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${y(d.count).toFixed(1)}" width="${bw.toFixed(1)}" height="${(base - y(d.count)).toFixed(1)}" rx="1.5" class="bar" style="animation-delay:${(0.4 + i * 0.012).toFixed(2)}s"/>`
  : "").join("");

const pi = days.indexOf(peak);
const [px, py] = pts[pi];
const [lx, ly] = pts[pts.length - 1];
const peakLabelX = Math.min(W - R - 70, Math.max(L + 70, px));

const stats = [
  [`${DAYS}D TOTAL`, total.toLocaleString("en-US")],
  ["DAILY AVG", (total / days.length).toFixed(1)],
  ["ACTIVE DAYS", `${activeDays}/${days.length}`],
  ["STREAK", `${streak}D`],
];
const chipW = 132, chipGap = 12;
const chipsX = W - R - stats.length * chipW - (stats.length - 1) * chipGap;
const chips = stats.map(([k, v], i) => {
  const cx = chipsX + i * (chipW + chipGap);
  return `<g class="chip" style="animation-delay:${0.15 + i * 0.12}s">
    <rect x="${cx}" y="28" width="${chipW}" height="50" rx="10" class="chipbg"/>
    <text x="${cx + 14}" y="48" class="chipk">${k}</text>
    <text x="${cx + 14}" y="69" class="chipv${k === "STREAK" ? " pink" : ""}">${v}</text></g>`;
}).join("");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${USER}: ${total} contributions in the last ${DAYS} days">
<defs>
  <linearGradient id="stroke" x1="0" x2="1" y1="0" y2="0">
    <stop offset="0" stop-color="#22D3EE"/><stop offset="0.55" stop-color="#8B5CF6"/><stop offset="1" stop-color="#EC4899"/>
  </linearGradient>
  <linearGradient id="fill" x1="0" x2="0" y1="0" y2="1">
    <stop offset="0" stop-color="#22D3EE" stop-opacity="0.38"/><stop offset="0.6" stop-color="#8B5CF6" stop-opacity="0.10"/><stop offset="1" stop-color="#8B5CF6" stop-opacity="0"/>
  </linearGradient>
  <linearGradient id="sweep" x1="0" x2="1" y1="0" y2="0">
    <stop offset="0" stop-color="#22D3EE" stop-opacity="0"/><stop offset="0.85" stop-color="#22D3EE" stop-opacity="0.10"/><stop offset="1" stop-color="#22D3EE" stop-opacity="0.45"/>
  </linearGradient>
  <filter id="glow" x="-10%" y="-30%" width="120%" height="160%">
    <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <clipPath id="plot"><rect x="${L}" y="${T - 10}" width="${cw}" height="${ch + 10}"/></clipPath>
</defs>
<style>
  text { font-family: 'JetBrains Mono','Fira Code',Consolas,'SF Mono',monospace; }
  .bg { fill: #0B0F19; stroke: #1E293B; }
  .title { fill: #E2E8F0; font-size: 20px; font-weight: 700; letter-spacing: 3px; }
  .sub { fill: #64748B; font-size: 12px; letter-spacing: 1.5px; }
  .live { fill: #22D3EE; animation: blink 1.6s ease-in-out infinite; }
  .grid { stroke: #1E293B; stroke-dasharray: 3 6; }
  .vgrid { stroke: #1E293B; }
  .axis { fill: #475569; font-size: 11px; letter-spacing: 1px; }
  .bar { fill: #22D3EE; opacity: 0; animation: bar 0.6s ease-out forwards; }
  .area { fill: url(#fill); opacity: 0; animation: fade 1.2s 0.8s ease-out forwards; }
  .line { fill: none; stroke: url(#stroke); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round;
          stroke-dasharray: 1; stroke-dashoffset: 1; animation: draw 2.4s 0.2s cubic-bezier(.6,0,.2,1) forwards; }
  .sweep { animation: sweep 5s 2.6s linear infinite; opacity: 0; }
  .chipbg { fill: #111827; stroke: #1E293B; }
  .chip { opacity: 0; animation: fade 0.6s ease-out forwards; }
  .chipk { fill: #64748B; font-size: 10px; letter-spacing: 1.5px; }
  .chipv { fill: #22D3EE; font-size: 18px; font-weight: 700; }
  .pink { fill: #EC4899; }
  .pop { opacity: 0; animation: fade 0.5s 2.4s ease-out forwards; }
  .ring { fill: none; stroke-width: 2; transform-box: fill-box; transform-origin: center; animation: ping 2s 2.6s ease-out infinite; opacity: 0; }
  .peaktxt { fill: #E2E8F0; font-size: 11px; letter-spacing: 1px; }
  @keyframes draw { to { stroke-dashoffset: 0; } }
  @keyframes fade { to { opacity: 1; } }
  @keyframes bar { to { opacity: 0.09; } }
  @keyframes blink { 0%,100% { opacity: 1; } 50% { opacity: 0.2; } }
  @keyframes ping { 0% { transform: scale(1); opacity: 0.9; } 100% { transform: scale(3.2); opacity: 0; } }
  @keyframes sweep { 0% { transform: translateX(0); opacity: 1; } 90% { opacity: 1; } 100% { transform: translateX(${cw}px); opacity: 0; } }
</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" class="bg"/>
<circle cx="36" cy="44" r="5" class="live"/>
<text x="52" y="50" class="title">ACTIVITY TELEMETRY</text>
<text x="36" y="74" class="sub">@${USER} · ${fmt(days[0].date).toUpperCase()} → ${fmt(days.at(-1).date).toUpperCase()}</text>
${chips}
${gridLines.join("")}
${monthTicks.join("")}
<g clip-path="url(#plot)">
  ${bars}
  <path d="${area}" class="area"/>
  <rect x="${L - 160}" y="${T}" width="160" height="${ch}" fill="url(#sweep)" class="sweep"/>
  <path d="${line}" class="line" pathLength="1" filter="url(#glow)"/>
</g>
<g class="pop">
  <line x1="${px}" x2="${px}" y1="${py}" y2="${base}" stroke="#8B5CF6" stroke-dasharray="2 4"/>
  <circle cx="${px}" cy="${py}" r="5" fill="#0B0F19" stroke="#8B5CF6" stroke-width="2.5"/>
  <circle cx="${px}" cy="${py}" r="5" stroke="#8B5CF6" class="ring"/>
  <text x="${peakLabelX}" y="${Math.max(T - 12, py - 16)}" class="peaktxt" text-anchor="middle">PEAK ${peak.count} · ${fmt(peak.date).toUpperCase()}</text>
  <circle cx="${lx}" cy="${ly}" r="5" fill="#EC4899"/>
  <circle cx="${lx}" cy="${ly}" r="5" stroke="#EC4899" class="ring"/>
</g>
<text x="${W - R}" y="${H - 16}" class="axis" text-anchor="end">SYNCED ${today} UTC</text>
</svg>
`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, svg);
console.log(`wrote ${OUT}: ${days.length} days, ${total} contributions, peak ${peak.count} on ${peak.date}, streak ${streak}`);
