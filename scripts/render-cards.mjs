// Renders the profile's stats, language and recent-work cards as SVG, once per colour scheme.
// Usage: GITHUB_TOKEN=... node scripts/render-cards.mjs [output-dir]
import { mkdir, writeFile } from 'node:fs/promises';

const LOGIN = 'jonax1337';
const PROFILE_REPOSITORY = 'jonax1337';
const OUTPUT_DIR = process.argv[2] ?? 'dist';
const TOP_LANGUAGE_COUNT = 6;
const CARD_WIDTH = 400;
const RECENT_CARD_WIDTH = 816;
const RECENT_REPOSITORY_COUNT = 4;
const RECENT_TEXT_BUDGET = 95;
const CARD_HEIGHT = 190;
const PADDING = 24;
const FIRST_ROW_Y = 70;
const ROW_HEIGHT = 24;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO_FONT_STACK = 'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';
const UNKNOWN_LANGUAGE_COLOR = '#71717a';

const THEMES = {
  dark: { background: '#0d1117', border: '#3d444d', text: '#f0f6fc', muted: '#9198a1' },
  light: { background: '#ffffff', border: '#d1d9e0', text: '#1f2328', muted: '#59636e' },
};

const PROFILE_QUERY = `query ($login: String!) {
  user(login: $login) {
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      contributionCalendar { totalContributions }
    }
    repositories(first: 100, ownerAffiliations: OWNER, isFork: false) {
      totalCount
      nodes {
        stargazerCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
    recent: repositories(
      first: 10, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false,
      orderBy: { field: PUSHED_AT, direction: DESC }
    ) {
      nodes {
        name
        description
        pushedAt
        isArchived
        primaryLanguage { color }
      }
    }
  }
}`;

await main();

async function main() {
  const user = await fetchUser(requireToken());
  const stats = collectStats(user);
  const languages = rankLanguages(user.repositories.nodes);
  const recentRepositories = selectRecentRepositories(user.recent.nodes);
  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const [schemeName, theme] of Object.entries(THEMES)) {
    await writeFile(`${OUTPUT_DIR}/stats-${schemeName}.svg`, renderStatsCard(stats, theme));
    await writeFile(`${OUTPUT_DIR}/languages-${schemeName}.svg`, renderLanguagesCard(languages, theme));
    await writeFile(`${OUTPUT_DIR}/recent-${schemeName}.svg`, renderRecentCard(recentRepositories, theme));
  }
}

function requireToken() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set; the GitHub GraphQL API requires one.');
  return token;
}

async function fetchUser(token) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: PROFILE_QUERY, variables: { login: LOGIN } }),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL request failed with HTTP ${response.status}.`);
  const { data, errors } = await response.json();
  if (errors) throw new Error(`GitHub GraphQL query for ${LOGIN} failed: ${JSON.stringify(errors)}`);
  return data.user;
}

function collectStats({ contributionsCollection: contributions, repositories }) {
  return [
    ['Contributions (last 12 months)', contributions.contributionCalendar.totalContributions],
    ['Commits', contributions.totalCommitContributions],
    ['Pull requests', contributions.totalPullRequestContributions],
    ['Stars earned', sum(repositories.nodes.map((repository) => repository.stargazerCount))],
    ['Repositories', repositories.totalCount],
  ];
}

function rankLanguages(repositories) {
  const languagesByName = new Map();
  for (const { size, node } of repositories.flatMap((repository) => repository.languages.edges)) {
    const language = languagesByName.get(node.name)
      ?? { name: node.name, color: node.color ?? UNKNOWN_LANGUAGE_COLOR, bytes: 0 };
    language.bytes += size;
    languagesByName.set(node.name, language);
  }
  const ranked = [...languagesByName.values()]
    .sort((first, second) => second.bytes - first.bytes)
    .slice(0, TOP_LANGUAGE_COUNT);
  const totalBytes = sum(ranked.map((language) => language.bytes));
  return ranked.map((language) => ({ ...language, share: language.bytes / totalBytes }));
}

function selectRecentRepositories(repositories) {
  return repositories
    .filter((repository) => !repository.isArchived && repository.name !== PROFILE_REPOSITORY)
    .slice(0, RECENT_REPOSITORY_COUNT);
}

function renderStatsCard(stats, theme) {
  const rows = stats.map(([label, value], index) => {
    const y = FIRST_ROW_Y + index * ROW_HEIGHT;
    return `<text x="${PADDING}" y="${y}" font-size="13" fill="${theme.muted}">${escapeXml(label)}</text>
  <text x="${CARD_WIDTH - PADDING}" y="${y}" font-size="13" font-weight="600" text-anchor="end" fill="${theme.text}">${value.toLocaleString('en-US')}</text>`;
  });
  return renderCard('stats', rows.join('\n  '), theme);
}

function renderLanguagesCard(languages, theme) {
  return renderCard('languages', `${renderLanguageBar(languages)}\n  ${renderLanguageLegend(languages, theme)}`, theme);
}

function renderRecentCard(repositories, theme) {
  const rightEdge = RECENT_CARD_WIDTH - PADDING;
  const rows = repositories.map((repository, index) => {
    const y = FIRST_ROW_Y + index * ROW_HEIGHT;
    const color = escapeXml(repository.primaryLanguage?.color ?? UNKNOWN_LANGUAGE_COLOR);
    const description = truncate(repository.description ?? '', RECENT_TEXT_BUDGET - repository.name.length);
    return `<circle cx="${PADDING + 5}" cy="${y - 4}" r="5" fill="${color}"/>
  <text x="${PADDING + 18}" y="${y}" font-size="13" font-weight="600" fill="${theme.text}">${escapeXml(repository.name)} <tspan font-weight="400" fill="${theme.muted}">${escapeXml(description)}</tspan></text>
  <text x="${rightEdge}" y="${y}" font-size="13" text-anchor="end" fill="${theme.muted}">${formatPushAge(repository.pushedAt)}</text>`;
  });
  const height = FIRST_ROW_Y + (repositories.length - 1) * ROW_HEIGHT + PADDING;
  return renderCard('recent', rows.join('\n  '), theme, RECENT_CARD_WIDTH, height);
}

function truncate(text, maxLength) {
  if (!text || maxLength <= 1) return '';
  const characters = [...text];
  if (characters.length <= maxLength) return text;
  return `${characters.slice(0, maxLength - 1).join('').trimEnd()}…`;
}

function formatPushAge(pushedAt) {
  if (!pushedAt) return '';
  const days = Math.floor((Date.now() - Date.parse(pushedAt)) / MS_PER_DAY);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`;
  const months = Math.floor(days / 30);
  return `${months} ${months === 1 ? 'month' : 'months'} ago`;
}

function renderLanguageBar(languages) {
  const barWidth = CARD_WIDTH - 2 * PADDING;
  let x = PADDING;
  const segments = languages.map((language) => {
    const width = language.share * barWidth;
    const segment = `<rect x="${x.toFixed(2)}" y="56" width="${width.toFixed(2)}" height="8" fill="${escapeXml(language.color)}"/>`;
    x += width;
    return segment;
  });
  return `<clipPath id="bar"><rect x="${PADDING}" y="56" width="${barWidth}" height="8" rx="4"/></clipPath>
  <g clip-path="url(#bar)">${segments.join('')}</g>`;
}

function renderLanguageLegend(languages, theme) {
  const columnWidth = (CARD_WIDTH - 2 * PADDING) / 2;
  const rowsPerColumn = Math.ceil(languages.length / 2);
  return languages.map((language, index) => {
    const x = PADDING + Math.floor(index / rowsPerColumn) * columnWidth;
    const y = 100 + (index % rowsPerColumn) * ROW_HEIGHT;
    const percent = `${(language.share * 100).toFixed(1)}%`;
    return `<circle cx="${x + 5}" cy="${y - 4}" r="5" fill="${escapeXml(language.color)}"/>
  <text x="${x + 18}" y="${y}" font-size="13" fill="${theme.text}">${escapeXml(language.name)} <tspan fill="${theme.muted}">${percent}</tspan></text>`;
  }).join('\n  ');
}

function renderCard(name, body, theme, width = CARD_WIDTH, height = CARD_HEIGHT) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(name)}">
  <style>text { font-family: ${FONT_STACK}; }</style>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${theme.background}" stroke="${theme.border}"/>
  <text x="${PADDING}" y="38" style='font-family: ${MONO_FONT_STACK}' font-size="15" font-weight="600" fill="${theme.muted}">~/<tspan fill="${theme.text}">${escapeXml(name)}</tspan></text>
  ${body}
</svg>
`;
}

function sum(numbers) {
  return numbers.reduce((total, number) => total + number, 0);
}

function escapeXml(text) {
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
}
