# Logic Apps UX Changelog Generator

Generates an HTML changelog for the [Azure/LogicAppsUX](https://github.com/Azure/LogicAppsUX) repository between two version tags. PRs are grouped by risk level (Low/Medium/High) based on the PR template fields.

## Prerequisites

- Node.js (v18+)
- GitHub Personal Access Token

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create a GitHub Personal Access Token

1. Go to GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Tokens (classic)**
2. Click **Generate new token (classic)**
3. Set expiration to **90 days or less** (required for Microsoft org)
4. Select scope: `public_repo`
5. Click **Generate token** and copy it

### 3. Authorize for Azure organization (SSO)

Since Azure/LogicAppsUX is under Microsoft's GitHub organization with SAML SSO:

1. Go to https://github.com/settings/tokens
2. Find your token and click **Configure SSO**
3. Click **Authorize** next to **Azure**

## Usage

### Windows Command Prompt

```cmd
set GITHUB_TOKEN=ghp_your_token_here
node generate-changelog.mjs --from v5.262.2 --to v5.273.1 --output changelog-5.262.2-to-5.273.1.html
```

### Bash / PowerShell

```bash
# Bash
export GITHUB_TOKEN="ghp_your_token_here"
node generate-changelog.mjs --from v5.262.2 --to v5.273.1 --output changelog-5.262.2-to-5.273.1.html

# PowerShell
$env:GITHUB_TOKEN="ghp_your_token_here"
node generate-changelog.mjs --from v5.262.2 --to v5.273.1 --output changelog-5.262.2-to-5.273.1.html
```

## Command Line Options

| Option | Required | Description |
|--------|----------|-------------|
| `--from` | Yes | Starting version tag (e.g., `v5.262.2`) |
| `--to` | Yes | Ending version tag (e.g., `v5.273.1`) |
| `--output` or `-o` | No | Output filename (default: `changelog.html`) |
| `--exclude-from` | No | Start of cherry-pick range to exclude |
| `--exclude-to` | No | End of cherry-pick range to exclude |

### Excluding Cherry-Picked PRs

If PRs were cherry-picked from an earlier release, you can exclude them:

```cmd
node generate-changelog.mjs --from v5.262.2 --to v5.273.1 --exclude-from v5.260.0 --exclude-to v5.262.2 --output changelog.html
```

## What Gets Filtered Out

The following PRs are automatically excluded from the changelog:

| Category | Reason |
|----------|--------|
| **DataMapper / Standalone / VS Code** | Out of scope for platform UX review |
| **ci/chore commits** | Infrastructure/maintenance changes |
| **LEGO localization PRs** | Automated localization updates |

## Output

The generated HTML file includes:

- PRs grouped by risk level (Low, Medium, High)
- PR title, number, author, and merge date
- Description from the "What & Why" section
- Area classification (Designer, Monitoring, Portal Integration, etc.)
- "Preview / New Feature Work" flag for DesignerV2/MCP changes

## Finding Version Tags

To see available tags in the LogicAppsUX repo:

```bash
git ls-remote --tags https://github.com/Azure/LogicAppsUX.git | grep -E "v5\.[0-9]+" | tail -20
```

Or visit: https://github.com/Azure/LogicAppsUX/tags
