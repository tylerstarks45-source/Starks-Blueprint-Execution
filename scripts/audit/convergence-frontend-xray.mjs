import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const mapPath = path.join(root, "docs/engineering/titan/phase43-capability-map.json");
const appPath = path.join(root, "artifacts/web/src/App.jsx");
const outputPath = path.join(root, "docs/engineering/convergence/project-convergence-149-frontend-xray.csv");
const contractMap = JSON.parse(fs.readFileSync(mapPath, "utf8"));
const appSource = fs.readFileSync(appPath, "utf8");

function listSourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(fullPath);
    if (!/\.(jsx?|tsx?)$/.test(entry.name)) return [];
    if (/(pocketbaseClient|apiServerClient|apiHeaders|Contracts)\.(jsx?|tsx?)$/.test(entry.name)) return [];
    return [fullPath];
  });
}

function csvCell(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

function posixRelative(filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

const webSources = listSourceFiles(path.join(root, "artifacts/web/src")).map((filePath) => ({
  filePath,
  relativePath: posixRelative(filePath),
  source: fs.readFileSync(filePath, "utf8"),
}));

const importedPages = new Map();
for (const match of appSource.matchAll(/(?:const|import)\s+([A-Z]\w+)\s*=?.*?import\(['"]@\/pages\/([^'"]+)['"]\)/gs)) {
  importedPages.set(match[2].replace(/\.jsx?$/, ""), match[1]);
}
for (const match of appSource.matchAll(/^import\s+([A-Z]\w+)\s+from\s+['"]@\/pages\/([^'"]+)['"];?/gm)) {
  importedPages.set(match[2].replace(/\.jsx?$/, ""), match[1]);
}
const pageRoutes = new Map();
for (const match of appSource.matchAll(/<Route\s+path="([^"]+)"\s+element=\{([\s\S]*?)\}\s*\/>/g)) {
  for (const [, component] of match[2].matchAll(/<([A-Z]\w+)\b/g)) {
    const pageFile = [...importedPages].find(([, importedName]) => importedName === component)?.[0];
    if (pageFile) {
      const routes = pageRoutes.get(pageFile) ?? [];
      routes.push(match[1]);
      pageRoutes.set(pageFile, routes);
    }
  }
}

const signedInCapabilities = contractMap.capabilities
  .filter((capability) => capability.surface === "signed_in_experience")
  .sort((left, right) => left.capabilityId.localeCompare(right.capabilityId));

const rows = signedInCapabilities.map((capability) => {
  const matchingFiles = new Set();
  let matchedOperations = 0;
  for (const endpoint of capability.apiEndpoints) {
    const routePath = `/api${endpoint.path}`;
    const parameterStart = routePath.indexOf("{");
    const routePrefix = parameterStart === -1 ? routePath : routePath.slice(0, parameterStart);
    const files = webSources.filter(({ source }) =>
      routePrefix.length > 5 && (source.includes(routePrefix) || source.includes(routePrefix.replace(/\/$/, ""))),
    );
    if (files.length) {
      matchedOperations += 1;
      for (const file of files) matchingFiles.add(file.relativePath);
    }
  }

  const pageFiles = [...matchingFiles]
    .filter((file) => file.startsWith("artifacts/web/src/pages/"))
    .map((file) => path.basename(file).replace(/\.jsx?$/, ""));
  const currentRoutes = [...new Set(pageFiles.flatMap((file) => pageRoutes.get(file) ?? []))];
  const endpointFiles = [...new Set(capability.apiEndpoints.map((endpoint) => endpoint.source?.file).filter(Boolean))];
  const permissions = capability.apiEndpoints.map((endpoint) => endpoint.permissions ?? {});
  const businessContext = capability.apiEndpoints.map((endpoint) => endpoint.businessContext ?? "unknown");
  const approvals = capability.apiEndpoints.map((endpoint) => endpoint.approvalRequirements ?? "unknown");
  const externalCandidates = capability.apiEndpoints
    .filter((endpoint) => /oauth|credential|provider|publish|payment|payout|transfer|send|webhook/i.test(`${endpoint.endpointId} ${endpoint.path}`))
    .map((endpoint) => endpoint.endpointId);

  return {
    capabilityId: capability.capabilityId,
    futurePageTarget: (capability.futurePages ?? []).join("; "),
    currentRoutes: currentRoutes.join("; ") || "No direct route resolved from matched page files",
    currentPageComponentFiles: [...matchingFiles].filter((file) => file.startsWith("artifacts/web/src/")).join("; ") || "No direct page/component/hook/context API path match",
    apiOperationCount: capability.apiEndpoints.length,
    apiPathPrefixMatches: `${matchedOperations}/${capability.apiEndpoints.length}`,
    backendRouteFiles: endpointFiles.join("; "),
    ashPathway: capability.ashExecutionPathway?.path ?? "Not declared",
    ashTool: capability.ashExecutionPathway?.tool ?? "Not declared",
    staticClassification: matchedOperations > 0
      ? "PARTIALLY CONNECTED — API path reference found; not proof of complete behavior"
      : "MISSING DIRECT UI/API REFERENCE — no matching API path found in page/component/hook/context source",
    authenticatedRuntimeStatus: "BLOCKED — no authenticated browser session was used for this static audit",
    permissions: [
      `auth=${permissions.filter((item) => item.authenticated).length}`,
      `active=${permissions.filter((item) => item.activeAccountRequired).length}`,
      `admin=${permissions.filter((item) => item.adminRequired).length}`,
      `owner=${permissions.filter((item) => item.ownerScoped).length}`,
      `public=${permissions.filter((item) => item.public).length}`,
    ].join("; "),
    businessContext: [
      `required=${businessContext.filter((item) => item === "required").length}`,
      `optional=${businessContext.filter((item) => item === "optional").length}`,
      `not_required=${businessContext.filter((item) => item === "not_required").length}`,
    ].join("; "),
    financialApprovalEndpoints: approvals.filter((item) => item === "owner_approval_required_for_sensitive_or_financial_mutation").length,
    durableMutationEndpoints: capability.apiEndpoints.filter((endpoint) => endpoint.executionStatus === "durable_or_audited_mutation").length,
    progressContract: [...new Set([
      ...(capability.progressEvents ?? []),
      ...capability.apiEndpoints.flatMap((endpoint) => endpoint.progressEvents ?? []),
    ])].join("; ") || "No progress event contract detected",
    loadingContract: (capability.loadingStates ?? []).join("; "),
    errorContract: (capability.errorStates ?? []).join("; "),
    emptyContract: (capability.emptyStates ?? []).join("; "),
    possibleExternalActionPaths: externalCandidates.join("; ") || "None detected by endpoint-name heuristic",
    externalActivationStatus: "NOT ACTIVATED — provider, payment, publishing and transfer actions were not executed",
  };
});

const columns = Object.keys(rows[0] ?? {});
const csv = [
  columns.map(csvCell).join(","),
  ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(",")),
].join("\n");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${csv}\n`);

const counts = rows.reduce((result, row) => {
  const key = row.staticClassification.startsWith("PARTIALLY")
    ? "partial_static_api_reference"
    : "no_direct_static_ui_api_reference";
  result[key] = (result[key] ?? 0) + 1;
  return result;
}, {});
console.log(JSON.stringify({
  sourceMapSignedInCapabilities: contractMap.statistics.signedInCapabilities,
  rowsWritten: rows.length,
  pageTargets: new Set(rows.flatMap((row) => row.futurePageTarget.split("; ").filter(Boolean))).size,
  classifications: counts,
  outputPath: posixRelative(outputPath),
  authenticatedRuntime: "not run",
}, null, 2));
